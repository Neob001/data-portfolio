#!/usr/bin/env python3
"""Tests for publish_release.py against an in-memory fake of the GitHub release API.

Invariant checked after every API call: manifest.json is either missing only inside the swap step
(delete -> rename), or every file it points to exists. Run: python3 test_publish_release.py
"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import publish_release as pr  # noqa: E402


class FakeGitHub:
    def __init__(self, assets=None, fail_upload_after=None):
        self.assets_by_id, self.next_id, self.calls = {}, 1, []
        self.gap_open, self.max_gap_calls, self.gap_calls = False, 0, 0
        self.uploads, self.fail_upload_after = 0, fail_upload_after
        for name, data in (assets or {}).items():
            self._add(name, data)

    def _add(self, name, data):
        assert name not in self.names(), f"duplicate asset {name}"
        aid, self.next_id = self.next_id, self.next_id + 1
        self.assets_by_id[aid] = {"id": aid, "name": name, "data": data, "browser_download_url": name}
        return self.assets_by_id[aid]

    def names(self):
        return {a["name"] for a in self.assets_by_id.values()}

    def by_name(self, name):
        return next((a for a in self.assets_by_id.values() if a["name"] == name), None)

    def _check(self, op):
        self.calls.append(op)
        m = self.by_name("manifest.json")
        if m is None:
            assert self.gap_open or not self.calls_had_manifest, f"manifest missing outside the swap after {op}"
            self.gap_calls += 1
            return
        self.calls_had_manifest = True
        missing = pr.files_of(json.loads(m["data"])) - self.names()
        assert not missing, f"live manifest points at missing files {sorted(missing)[:3]} after {op}"

    calls_had_manifest = False

    # API surface used by publish()
    def release(self):
        return {"id": 1}

    def assets(self, rel_id):
        return [dict(a) for a in self.assets_by_id.values()]

    def upload(self, rel_id, name, payload, ctype):
        self.uploads += 1
        if self.fail_upload_after is not None and self.uploads > self.fail_upload_after:
            raise RuntimeError("upload failed")
        a = self._add(name, payload)
        self._check(f"upload {name}")
        return {"id": a["id"]}

    def delete(self, asset_id):
        name = self.assets_by_id[asset_id]["name"]
        if name == "manifest.json":
            self.gap_open = True
        del self.assets_by_id[asset_id]
        self._check(f"delete {name}")

    def rename(self, asset_id, name):
        assert name not in self.names()
        self.assets_by_id[asset_id]["name"] = name
        self.assets_by_id[asset_id]["browser_download_url"] = name  # GitHub's URL follows the name
        self.gap_open = False
        self._check(f"rename -> {name}")

    def download(self, asset):
        return self.by_name(asset["browser_download_url"])["data"]


def build_dir(built_at, shards=3, tech=True):
    d = tempfile.mkdtemp()
    m = {"format": 2, "built_at": built_at, "jobs": 10, "directory": "directory.json.gz",
         "shards": [{"file": f"shards/s{i}.jsonl.br"} for i in range(shards)]}
    if tech:
        m["companies_tech"] = "companies_tech.json.gz"
        open(os.path.join(d, "companies_tech.json.gz"), "wb").write(f"tech-{built_at}".encode())
    os.makedirs(os.path.join(d, "shards"))
    for i in range(shards):
        open(os.path.join(d, f"shards/s{i}.jsonl.br"), "wb").write(f"{built_at}-{i}".encode())
    open(os.path.join(d, "directory.json.gz"), "wb").write(b"dir")
    open(os.path.join(d, "build_report.json"), "w").write(json.dumps({"boards_skipped_budget": 0}))
    json.dump(m, open(os.path.join(d, "manifest.json"), "w"))
    return d


def legacy_release(shards=3):
    """The release as the old publisher left it: unstamped names."""
    m = {"format": 2, "built_at": "2026-10-08T03:18:07.165Z", "directory": "directory.json.gz",
         "shards": [{"file": f"shard-{i}.jsonl.br"} for i in range(shards)]}
    assets = {"manifest.json": json.dumps(m).encode(), "directory.json.gz": b"d"}
    assets.update({f"shard-{i}.jsonl.br": b"x" for i in range(shards)})
    return assets


def add_agg(d, shards=2, desc=3):
    """Give a build dir an aggregator part (manifest.agg.himalayas) with its shard and description files."""
    m = json.load(open(os.path.join(d, "manifest.json")))
    os.makedirs(os.path.join(d, "desc"))
    m["agg"] = {"himalayas": {"jobs": 5, "shards": [{"file": f"shards/himalayas-b0-p{i}.jsonl.br", "ats": "himalayas"} for i in range(shards)],
                              "desc": [f"desc/himalayas-{i:04d}.jsonl.br" for i in range(desc)]}}
    for s in m["agg"]["himalayas"]["shards"]:
        open(os.path.join(d, s["file"]), "wb").write(b"agg-shard")
    for f in m["agg"]["himalayas"]["desc"]:
        open(os.path.join(d, f), "wb").write(b"agg-desc")
    json.dump(m, open(os.path.join(d, "manifest.json"), "w"))
    return d


class PublishTest(unittest.TestCase):
    def live(self, gh):
        return json.loads(gh.by_name("manifest.json")["data"])

    def test_rate_limited_upload_is_sent_again(self):
        import email.message
        import urllib.error
        gh = pr.GitHub("o/r", "t")
        waits, calls = [], []
        hdr = email.message.Message()
        hdr["Retry-After"] = "7"

        def call(method, url, body=None, ctype=None):
            calls.append(url)
            if len(calls) <= 2:
                raise urllib.error.HTTPError(url, 403, "rate limited", hdr if len(calls) == 1 else email.message.Message(), None)
            return {"id": 9}
        gh.call, gh.sleep = call, waits.append
        self.assertEqual(gh.upload(1, "a.br", b"x", "application/octet-stream"), {"id": 9})
        self.assertEqual((len(calls), waits), (3, [7, 60]))
        calls.clear()
        gh.call = lambda *a, **k: (_ for _ in ()).throw(urllib.error.HTTPError("u", 422, "exists", email.message.Message(), None))
        with self.assertRaises(urllib.error.HTTPError):
            gh.upload(1, "a.br", b"x", "application/octet-stream")

    def test_rate_limited_or_failing_delete_and_rename_are_sent_again(self):
        import email.message
        import urllib.error
        gh = pr.GitHub("o/r", "t")
        waits, calls = [], []
        hdr = email.message.Message()
        hdr["Retry-After"] = "9"
        answers = []

        def call(method, url, body=None, ctype=None):
            calls.append(method)
            code = answers.pop(0)
            if code:
                raise urllib.error.HTTPError(url, code, "x", hdr if code == 403 else email.message.Message(), None)
        gh.call, gh.sleep = call, waits.append
        answers[:] = [403, 502, 0]
        gh.delete(5)
        self.assertEqual((calls, waits), (["DELETE"] * 3, [9, 60]))
        calls.clear(), waits.clear()
        answers[:] = [503, 404]  # the first attempt did delete it
        gh.delete(5)
        self.assertEqual((calls, waits), (["DELETE"] * 2, [30]))
        calls.clear(), waits.clear()
        answers[:] = [429, 0]
        gh.rename(5, "manifest.json")
        self.assertEqual((calls, waits), (["PATCH"] * 2, [30]))
        for first in ([404], [422], [401], [503, 503, 503, 503], [503, 404, 0]):  # not repeated / given up / 404 only counts for a delete
            calls.clear(), waits.clear()
            answers[:] = list(first)
            with self.assertRaises(urllib.error.HTTPError):
                (gh.rename(5, "m") if first == [503, 404, 0] else gh.delete(5))
            self.assertEqual(len(calls), 4 if len(first) == 4 else 2 if len(first) == 3 else 1, first)

    def test_failed_cleanup_does_not_fail_the_publish_and_is_finished_next_time(self):
        class Flaky(FakeGitHub):
            stale_deletes_allowed = 2

            def delete(self, asset_id):
                if self.assets_by_id[asset_id]["name"] != "manifest.json":
                    if self.stale_deletes_allowed == 0:
                        raise RuntimeError("HTTP Error 403: rate limit exceeded")
                    self.stale_deletes_allowed -= 1
                super().delete(asset_id)
        gh = Flaky(legacy_release())
        b1 = pr.publish(gh, build_dir("2026-10-09T03:18:07.165Z"), log=lambda *_: None)
        b2 = pr.publish(gh, build_dir("2026-10-10T03:18:07.165Z"), log=lambda *_: None)  # removes the 2 it may: legacy leftovers stay
        logged = []
        gh.stale_deletes_allowed = 1
        b3 = pr.publish(gh, build_dir("2026-10-11T03:18:07.165Z"), log=logged.append)  # must not raise
        self.assertTrue(all(s["file"].startswith(b3) for s in self.live(gh)["shards"]), "the new index is live")
        self.assertFalse(pr.files_of(self.live(gh)) - gh.names())
        self.assertTrue(any(n.startswith(b1) for n in gh.names()), "old files are still there")
        self.assertTrue(any("cleanup stopped" in line and "old files stay until the next publish" in line for line in logged), logged)
        gh.stale_deletes_allowed = 10 ** 6
        b4 = pr.publish(gh, build_dir("2026-10-12T03:18:07.165Z"), log=lambda *_: None)
        self.assertEqual({n.split("-")[0] for n in gh.names()}, {"manifest.json", b3, b4}, "the next publish removes everything older")

        class NoList(FakeGitHub):
            listed = 0

            def assets(self, rel_id):
                self.listed += 1
                if self.listed % 2 == 0:  # the second listing of a publish is the one before the cleanup
                    raise RuntimeError("HTTP Error 502")
                return super().assets(rel_id)
        gh = NoList(legacy_release())
        pr.publish(gh, build_dir("2026-10-09T03:18:07.165Z"), log=lambda *_: None)
        self.assertFalse(pr.files_of(self.live(gh)) - gh.names())

    def test_aggregator_files_are_published_kept_one_cycle_and_then_removed(self):
        gh = FakeGitHub(legacy_release())
        b1 = pr.publish(gh, add_agg(build_dir("2026-12-05T03:00:00.000Z")), log=lambda *_: None)
        live = self.live(gh)
        agg = live["agg"]["himalayas"]
        self.assertEqual([s["file"] for s in agg["shards"]], [f"{b1}-agg-himalayas-shard-{i}.jsonl.br" for i in range(2)])
        self.assertEqual(agg["desc"], [f"{b1}-agg-himalayas-desc-{i}.jsonl.br" for i in range(3)])
        self.assertTrue(set(agg["desc"]) | {s["file"] for s in agg["shards"]} <= gh.names())
        self.assertEqual(len(live["shards"]), 3)  # the employer-board list is untouched
        # next night without the source (flag off / read failed): the old files stay one cycle, then go
        b2 = pr.publish(gh, build_dir("2026-12-06T03:00:00.000Z"), log=lambda *_: None)
        self.assertNotIn("agg", self.live(gh))
        self.assertIn(f"{b1}-agg-himalayas-desc-0.jsonl.br", gh.names())
        pr.publish(gh, build_dir("2026-12-07T03:00:00.000Z"), log=lambda *_: None)
        self.assertFalse(any("-agg-" in n for n in gh.names()))
        self.assertTrue(any(n.startswith(b2) for n in gh.names()))

    def test_stored_description_files_are_published_kept_one_cycle_and_then_removed(self):
        def add_desc(d, n=3):
            m = json.load(open(os.path.join(d, "manifest.json")))
            os.makedirs(os.path.join(d, "desc"), exist_ok=True)
            m["desc"] = {"paylocity": {"jobs": 5, "block_jobs": 2000, "files": [f"desc/paylocity-{i:04d}.jsonl.br" for i in range(n)]}}
            for i, f in enumerate(m["desc"]["paylocity"]["files"]):
                open(os.path.join(d, f), "wb").write(b"text-%d" % i)
            json.dump(m, open(os.path.join(d, "manifest.json"), "w"))
            return d
        gh = FakeGitHub(legacy_release())
        b1 = pr.publish(gh, add_desc(add_agg(build_dir("2026-12-05T03:00:00.000Z"))), log=lambda *_: None)
        live = self.live(gh)
        files = live["desc"]["paylocity"]["files"]
        self.assertEqual(files, [f"{b1}-desc-paylocity-{i}.jsonl.br" for i in range(3)])
        # each published file is the block the manifest entry stood for, in order
        self.assertEqual([gh.by_name(f)["data"] for f in files], [b"text-0", b"text-1", b"text-2"])
        self.assertEqual(live["desc"]["paylocity"]["jobs"], 5)
        # the aggregator files next to them are untouched by the new names
        self.assertEqual(live["agg"]["himalayas"]["desc"], [f"{b1}-agg-himalayas-desc-{i}.jsonl.br" for i in range(3)])
        # the manifest goes live only after its description files are there: the files of the new build are kept
        b2 = pr.publish(gh, add_desc(build_dir("2026-12-06T03:00:00.000Z"), n=2), log=lambda *_: None)
        self.assertEqual(self.live(gh)["desc"]["paylocity"]["files"], [f"{b2}-desc-paylocity-{i}.jsonl.br" for i in range(2)])
        self.assertIn(f"{b1}-desc-paylocity-2.jsonl.br", gh.names())  # the previous build's files stay one cycle
        pr.publish(gh, build_dir("2026-12-07T03:00:00.000Z"), log=lambda *_: None)
        self.assertNotIn("desc", self.live(gh))
        self.assertFalse(any(n.startswith(b1) for n in gh.names()))
        self.assertIn(f"{b2}-desc-paylocity-0.jsonl.br", gh.names())
        pr.publish(gh, build_dir("2026-12-08T03:00:00.000Z"), log=lambda *_: None)
        self.assertFalse(any("-desc-paylocity-" in n for n in gh.names()))

    def test_build_id(self):
        self.assertEqual(pr.build_id({"built_at": "2026-10-09T03:18:07.165Z"}), "b20261009T031807")

    def test_first_publish_over_legacy_keeps_legacy_files_for_one_cycle(self):
        gh = FakeGitHub(legacy_release())
        bid = pr.publish(gh, build_dir("2026-10-09T03:18:07.165Z"), log=lambda *_: None)
        live = self.live(gh)
        self.assertEqual(live["directory"], f"{bid}-directory.json.gz")
        self.assertTrue(all(s["file"].startswith(bid + "-") for s in live["shards"]))
        self.assertIn("shard-0.jsonl.br", gh.names())  # previous build kept for in-flight runs
        self.assertNotIn(f"{bid}-manifest.json", gh.names())
        self.assertEqual(gh.gap_calls, 1)  # only the delete -> rename step

    def test_third_build_removes_the_oldest(self):
        gh = FakeGitHub(legacy_release())
        b1 = pr.publish(gh, build_dir("2026-10-09T03:18:07.165Z"), log=lambda *_: None)
        b2 = pr.publish(gh, build_dir("2026-10-10T03:18:07.165Z", shards=2), log=lambda *_: None)
        names = gh.names()
        self.assertFalse(any(n.startswith("shard-") for n in names))  # legacy gone
        self.assertIn(f"{b1}-shard-2.jsonl.br", names)  # previous build kept
        self.assertTrue(all(s["file"].startswith(b2) for s in self.live(gh)["shards"]))
        self.assertEqual(len(names), 1 + (1 + 3 + 1 + 1) + (1 + 2 + 1 + 1))  # manifest + (directory, shards, build report, tech) x 2 builds

    def test_rerun_of_same_build_replaces_its_files(self):
        gh = FakeGitHub(legacy_release())
        d = build_dir("2026-10-09T03:18:07.165Z")
        pr.publish(gh, d, log=lambda *_: None)
        pr.publish(gh, d, log=lambda *_: None)
        self.assertEqual(len(self.live(gh)["shards"]), 3)

    def test_failed_upload_leaves_old_index_live_and_complete(self):
        gh = FakeGitHub(legacy_release(), fail_upload_after=2)
        with self.assertRaises(RuntimeError):
            pr.publish(gh, build_dir("2026-10-09T03:18:07.165Z"), log=lambda *_: None)
        self.assertEqual(self.live(gh)["shards"][0]["file"], "shard-0.jsonl.br")

    def test_unreadable_previous_manifest_skips_cleanup(self):
        assets = legacy_release()
        assets["manifest.json"] = b"{not json"
        gh = FakeGitHub(assets)
        gh.calls_had_manifest = False
        gh._check = lambda op: None  # the broken manifest itself can't be validated
        pr.publish(gh, build_dir("2026-10-09T03:18:07.165Z"), log=lambda *_: None)
        self.assertIn("shard-0.jsonl.br", gh.names())

    def test_build_report_is_published_and_referenced(self):
        gh = FakeGitHub(legacy_release())
        bid = pr.publish(gh, build_dir("2026-10-21T08:26:37.000Z"), log=lambda *_: None)
        live = self.live(gh)
        self.assertEqual(live["build_report"], f"{bid}-build_report.json")
        self.assertIn(live["build_report"], gh.names())

    def test_companies_tech_is_published_stamped_and_kept_one_cycle(self):
        gh = FakeGitHub(legacy_release())
        b1 = pr.publish(gh, build_dir("2026-11-17T03:00:00.000Z"), log=lambda *_: None)
        live = self.live(gh)
        self.assertEqual(live["companies_tech"], f"{b1}-companies_tech.json.gz")
        self.assertEqual(gh.by_name(live["companies_tech"])["data"], b"tech-2026-11-17T03:00:00.000Z")
        b2 = pr.publish(gh, build_dir("2026-11-18T03:00:00.000Z"), log=lambda *_: None)
        self.assertIn(f"{b1}-companies_tech.json.gz", gh.names())  # previous build kept for in-flight runs
        pr.publish(gh, build_dir("2026-11-19T03:00:00.000Z"), log=lambda *_: None)
        self.assertNotIn(f"{b1}-companies_tech.json.gz", gh.names())
        self.assertIn(f"{b2}-companies_tech.json.gz", gh.names())

    def test_build_without_companies_tech(self):
        gh = FakeGitHub(legacy_release())
        pr.publish(gh, build_dir("2026-11-17T03:00:00.000Z", tech=False), log=lambda *_: None)
        self.assertNotIn("companies_tech", self.live(gh))

    def test_empty_release(self):
        gh = FakeGitHub({})
        pr.publish(gh, build_dir("2026-10-09T03:18:07.165Z"), log=lambda *_: None)
        self.assertEqual(len(self.live(gh)["shards"]), 3)


if __name__ == "__main__":
    unittest.main(verbosity=1)
