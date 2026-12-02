# Code signing policy

Signal Atlas is preparing for a SignPath Foundation application. The Foundation has not approved this project or signed a release. If the project is accepted, Windows releases signed under the program will carry this credit: Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Maintainer and review

[y-yamamoto-github](https://github.com/y-yamamoto-github) maintains the public source, reviews changes from external contributors and is the release signing approver. Repository writers and signing approvers must use multi-factor authentication on GitHub and SignPath. Each release signing request requires the maintainer's approval. [Privacy policy](PRIVACY.md) · [Downloads](DOWNLOADS.md)

## Windows builds

The Windows workflow runs on GitHub-hosted runners. The default validation mode runs tests, builds the application, opens it in a desktop smoke test and checks its Windows version information. Pull requests run validation only. The release signing mode accepts builds from the default branch. It sends the workflow's own artifact ID to SignPath, checks the returned publisher and timestamp, compares the signed payload with the tested executable, and verifies the third-party notices. Publishing a release is a separate maintainer action.

## Connecting an approved SignPath project

1. In SignPath, link this public GitHub repository as the trusted build source, select the release workflow and restrict signing to the main branch. Configure an approver and a policy requiring manual release approval. Apply the [Windows artifact configuration](.signpath/windows-exe.xml) using the slug `windows-exe`.
2. In GitHub Actions repository variables, set `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG` and `SIGNPATH_SIGNING_POLICY_SLUG` to the values from that project. Save the submitter credential as the environment secret `SIGNPATH_API_TOKEN` in `signpath-release`.
3. In Actions, run **Build Windows executable** on `main`. Choose `validate` to test without uploading a binary or contacting SignPath. Choose `sign` only after the project and its distribution terms have been approved. Review the request in SignPath before approving it. For distribution, include the verified EXE, SHA-256 checksum and third-party notices and link this policy in the release notes.

See [SignPath's GitHub integration](https://docs.signpath.io/trusted-build-systems/github) and the [Foundation program conditions](https://signpath.org/terms.html).
