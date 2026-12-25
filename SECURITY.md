# Security policy

## Report a vulnerability

Use GitHub's private vulnerability reporting: open the
[Security tab](https://github.com/siinghd/brookmd/security) of this repository and choose
**Report a vulnerability**. Only the maintainers can read the report.

Please do not put the details in a public issue, pull request or discussion. If the button
is missing, open an issue that says only that you have a security report, and wait for a
private channel.

Useful in a report:

- the package and version, and the renderer (React, DOM, server, …)
- the smallest markdown input and configuration that show the problem
- what happens, and in which browser or runtime

## Supported versions

Fixes go into the latest release of each package. Older versions do not get patches.

## What counts

These hold for untrusted markdown, such as model output, with the default configuration.
A way around any of them is a vulnerability:

- the rendered HTML runs no script and has no event handler
- `javascript:` and `vbscript:` URLs do not reach a link or an image, and neither do `data:`
  URLs that could run a script there
- nothing in the markdown makes the parser read outside its memory or crash the page

So is a way around a policy you set with `createUrlPolicy`, `htmlAllowlist`,
`componentTags` or `urlTransform`, unless the documentation lists it as not covered.

Please also report markdown that takes far longer to parse or render than other text of its
size.

These are documented behaviour, not vulnerabilities:

- `unsafeHtml: true` lets HTML through. It is for text you trust.
- A markdown image may be a `data:image/svg+xml` URL. A browser runs no script in an SVG
  loaded through `<img>`. The same URL on a link becomes `#`.
- Remote images load, unless you use `createUrlPolicy` or a Content-Security-Policy.
- What your own `components`, `decorators` or `sanitize` functions return is trusted.

The [security section of the package README](packages/brookmd/README.md#security) has the
full model.
