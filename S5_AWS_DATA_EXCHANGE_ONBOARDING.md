# S-5: what AWS Data Exchange onboarding needs from the owner (not started)

Source: AWS Data Exchange User Guide, "Getting started as a provider" and "Publishing guidelines", read 2026-12-03.

## 1. Eligibility: the gating item
AWS only accepts providers who are a permanent resident or citizen of, or a business entity incorporated in:
Australia, Bahrain, any EU member state, **Hong Kong SAR**, Israel, Japan, New Zealand, Norway, Qatar, Switzerland, UAE, UK, US.
Mainland China is not on the list. With a mainland address this needs a company (or residency) in a listed place, e.g. a Hong Kong company.

## 2. What you would have to do yourself (I do not enter any of this)
- An AWS account in good standing, registered as an **AWS Marketplace seller** (legal name, public profile, seller terms accepted).
- For paid products: a **tax form** (W-8 for non-US sellers), a VAT/GST number where the country requires one, and **US bank details** (or a Hyperwallet virtual US account).
- A **support case** asking the AWS Data Exchange team to qualify you as a provider; they contact you to complete it.
- A **Data Subscription Agreement** (the licence text buyers accept) and a listing with valid contact information.

## 3. Ongoing obligations that conflict with our rules
- "A defined customer support process" and **answers to subscriber support questions within 1 business day**. This conflicts with the zero-human-customer-contact rule.
- You may only distribute data you have the legal right to distribute. Sources whose terms forbid redistribution (the new Tier A) could not go into an AWS product.
- No information that identifies a person unless it is publicly available information (our jobs data has none).
- Data must be kept regularly updated.

## 4. Not confirmed yet
- AWS's fee on data product sales and the monthly storage cost of hosting the index on S3 (AWS charges are new costs outside the Apify free plan).
- Whether a daily jobs feed is delivered as files (S3 data set revisions) or needs an API product (API products must go through Amazon API Gateway).

## 5. Decision for the owner
Go only if (1) is solvable and you accept the 1-business-day support duty. If yes, the first build step is a file-based daily jobs data set from the existing index.
