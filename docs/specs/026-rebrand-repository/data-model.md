# Data model 026 — Names and addresses

## 1. Changed

| Where | Old | New |
|---|---|---|
| GitHub repository | `bogdanvaduva/FUXA-B` | `bogdanvaduva/AquaSolvusSCADA` |
| Docs site | `bogdanvaduva.github.io/FUXA-B/` | `bogdanvaduva.github.io/AquaSolvusSCADA/` |
| Docker image | `frangoteam/fuxa` (upstream, in docs) | `ghcr.io/bogdanvaduva/aquasolvusscada` |
| Desktop `appId` | `com.frangoteam.fuxa` | `com.bogdanvaduva.aquasolvusscada` |
| Desktop npm name | `fuxa` | `aquasolvusscada` |
| Desktop profile folder | `<appData>/FUXA` (packaged), `<appData>/fuxa` (`electron .`) | `<appData>/AquaSolvusSCADA`, `<appData>/aquasolvusscada` |
| Desktop config folder | `<appData>/fuxa-app` | `<appData>/aquasolvusscada-app` |
| Desktop default project folder | `~/FUXA-Project` | `~/AquaSolvusSCADA-Project` |

## 2. Added

| What | Where |
|---|---|
| User site redirect repository | `bogdanvaduva/bogdanvaduva.github.io`: `FUXA-B/**/index.html`, `404.html`, `index.html`, `README.md`, `.nojekyll` |
| Redirect generator | `tools/docs-redirects/build.js` |
| Profile migration | `app/electron/migrate-profile.js` |
| Docker publish workflow | `.github/workflows/docker-publish.yml` |

## 3. Removed

`.github/workflows/docker-ghcr.yml`, `docker_image.yml`, `docker_rc.yml`, `docker_release.yml`.

## 4. Unchanged (spec 025 ADR-001 list, minus the desktop entries)

`FUXA_*` variables, `fuxa_*` tables and channels, `.fuxap`, cookies, headers, device types and the
built-in device `FUXA`, `fuxaScriptAPI`, Node-RED node types, the paths inside the Docker image
(`/usr/src/app/FUXA/...`), the `FUXA_IMAGE` build argument name of the Node-RED example.

## 5. Addresses switched in TASK-005

`mkdocs.yml` (`site_url`, `repo_url` link, footer), `README.md`, `CONTRIBUTING.md`, `SECURITY.md`,
`client/package.json` and `server/package.json` `repository.url`, `app/electron/main.js` Help link,
`client/src/app/editor/setup/setup.component.ts` Help link, `docs/*.md` repository links
(`Code-Architecture`, `HowTo-ODBC`, `HowTo-Widgets`, `Installing-and-Running`, `index`, `live-demo`,
`storage-schema`), the local `origin` remote. Kept: past CHANGELOG entries, closed specs, the mkdocs
redirect key `Using-FUXA-B.md`.
