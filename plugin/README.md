# reviewproof: review-round skill

One skill, `review-round`, for reviewproof, a per-pull-request review ledger. It drives a review
round with the reviewproof CLI: start, read the diff, run the gates, record sourced findings and the
verdict, write the draft, then stop so the person can read it and post it. The skill needs the
reviewproof CLI on the PATH.

## Data

The skill itself sends nothing. The reviewproof CLI it runs talks to the pull request's host:

- It reads the pull request (title, description, comments and their authors, CI checks, the diff)
  from GitHub through `gh`, or from GitLab through its API with the person's token.
- It keeps the review ledger, logs and drafts on the person's machine, in reviewproof's home
  folder. Nothing goes to vannt-dev or any other service.
- Posting the review note back to the pull request is done by the person, outside Claude
  (`reviewproof post --approved-by <name>`).
