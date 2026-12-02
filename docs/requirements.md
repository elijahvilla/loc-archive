# Localization Reference Archive: Requirements and Platform Evaluation

**Scope:** choose a platform for a localization team's reference archive (glossaries, style guides, past scripts, UI-string sheets, character notes) that covers organization, retrieval, version control, governance and long-term preservation.
**Method:** stakeholder personas → 15 weighted requirements → desk evaluation of three platforms from their public documentation, scored 1–5 → weighted total and a sensitivity check.
**Assumption:** the organization already uses Microsoft 365 (Outlook, Teams, Entra ID sign-in). If that's false, requirement 7 and part of 12 change and the result should be re-run.

> This is a student evaluation based on vendor documentation and hands-on prototyping, not a vendor bake-off with production pilots. Before any purchase it should be validated with a pilot library and real users.

---

## 1. Stakeholders

| Persona | Who | Needs | Pain today |
|---|---|---|---|
| **Translator / vendor** | In-house or contracted translator working one language | Find the approved term or a past line fast, in their own language; trust it's the current version | Searching shared drives by file name; several "FINAL v2" copies |
| **Localization editor / lead** | Owns glossary and style guide for a language | Publish updates, see what changed and who changed it, retire old versions | No change history; edits overwrite each other |
| **Localization producer** | Plans releases across languages | Know which references exist per title and language; control who sees pre-release material | Pre-release scripts emailed or copied to open folders |
| **IT / systems admin** | Runs the platform | Single sign-on, permissions by group, low maintenance, backups | Another system to patch and secure |
| **Legal / compliance** | Protects unannounced content | Restrict and audit access to confidential material; retention rules | No audit trail of who opened what |

## 2. Requirements and weights

Weights sum to 100. MoSCoW priority: **M** = must, **S** = should, **C** = could.

| # | Requirement | Priority | Weight |
|---|---|---|---|
| 1 | Full-text search across document content, including Japanese (no word spacing) | M | 8 |
| 2 | Structured metadata (title, language, asset type, game, version) with a managed taxonomy | M | 8 |
| 3 | Version history with compare and restore | M | 8 |
| 4 | Granular role-based permissions (by group, library, folder, item) | M | 9 |
| 5 | Controls for confidential pre-release material (labels, sharing limits, DLP) | M | 8 |
| 6 | Audit logging of views and changes | S | 6 |
| 7 | Integration with Microsoft 365 (Teams, Outlook, Office editing) and single sign-on | M | 9 |
| 8 | Long-term preservation: retention policies, records declaration, fixity | S | 7 |
| 9 | Bulk migration from Windows file shares with metadata | S | 6 |
| 10 | Ease of use for non-technical translators | S | 7 |
| 11 | Multilingual interface and full Unicode support | S | 5 |
| 12 | Low administration overhead / no new infrastructure to run | S | 6 |
| 13 | Licensing cost | C | 4 |
| 14 | Scalability and storage | C | 4 |
| 15 | API and workflow automation | C | 5 |
| | **Total** | | **100** |

## 3. Platforms evaluated

- **SharePoint Online** (Microsoft 365): document libraries, content types and site columns, managed metadata term store, major/minor versioning, Microsoft Purview (sensitivity labels, retention labels, audit, DLP), Microsoft Search, Graph API and Power Automate.
- **ResourceSpace**: open-source digital asset management (DAM) focused on media assets; metadata fields, collections, user groups and permissions, self-hosted (PHP/MySQL) or vendor-hosted.
- **Alfresco** (Hyland): enterprise content management (ECM) with content models, Solr/Elasticsearch search, versioning, records management (Governance Services), REST and CMIS APIs; Community (self-hosted) or Enterprise/cloud editions.

## 4. Scoring matrix

Scores: 1 = poor, 3 = adequate, 5 = excellent fit. Weighted score = weight × score; maximum 500.

| # | Requirement | Wt | SharePoint Online | ResourceSpace | Alfresco |
|---|---|---|---|---|---|
| 1 | Full-text search incl. Japanese | 8 | 4 | 3 | 4 |
| 2 | Metadata and taxonomy | 8 | 4 | 5 | 5 |
| 3 | Version history | 8 | 5 | 3 | 5 |
| 4 | Role-based permissions | 9 | 4 | 3 | 4 |
| 5 | Confidential material controls | 8 | 5 | 2 | 3 |
| 6 | Audit logging | 6 | 5 | 3 | 4 |
| 7 | Microsoft 365 integration and SSO | 9 | 5 | 1 | 2 |
| 8 | Long-term preservation | 7 | 4 | 3 | 5 |
| 9 | Bulk migration from file shares | 6 | 4 | 4 | 4 |
| 10 | Ease of use for translators | 7 | 4 | 4 | 2 |
| 11 | Multilingual UI and Unicode | 5 | 5 | 4 | 4 |
| 12 | Low admin overhead | 6 | 5 | 2 | 2 |
| 13 | Licensing cost | 4 | 4 | 4 | 2 |
| 14 | Scalability and storage | 4 | 4 | 3 | 5 |
| 15 | API and automation | 5 | 5 | 3 | 4 |
| | **Weighted total (of 500)** | | **447** | **306** | **367** |
| | **Percent of maximum** | | **89.4%** | **61.2%** | **73.4%** |

### Scoring notes
- **Search (1):** all three search document content. Japanese needs a tokenizer that handles unspaced text; SharePoint and Alfresco (Solr/Elasticsearch language analyzers) handle it. ResourceSpace indexes metadata well, but full-text indexing of document content is more limited.
- **Metadata (2):** ResourceSpace and Alfresco were built around rich metadata models. SharePoint's content types and term store cover the schema in this project (see §6) but are less flexible for nested models.
- **Confidential material (5):** SharePoint inherits Purview sensitivity labels, conditional access and external-sharing limits from the tenant. With the other two, these controls have to be built and secured separately.
- **Preservation (8):** Alfresco's records management is the strongest. SharePoint's retention labels and records declaration cover the stated need. None of the three replaces a format-preservation plan (open formats, checksums), which the prototype models with SHA-256 fixity per version.
- **Ease of use (10):** translators already use Office and Teams. Alfresco's interface has the steepest learning curve of the three.
- **Cost (13):** scored on incremental cost to an organization already licensed for Microsoft 365. ResourceSpace is open source but still needs hosting and admin time.

## 5. Sensitivity check

| Scenario | SharePoint Online | ResourceSpace | Alfresco |
|---|---|---|---|
| Weighted (above) | **89.4%** | 61.2% | 73.4% |
| Equal weights (average score) | **4.47** | 3.13 | 3.67 |
| Remove rows 7 and 12 (if the org did not use M365) | **87.5%** | 67.1% | 79.3% |

The ranking doesn't change in any scenario. Alfresco gets closest when Microsoft 365 integration is taken out, which is why it's the fallback.

## 6. Recommendation

**Use SharePoint Online** as the localization reference archive.

1. **It fits the existing Microsoft 365 environment.** Sign-in, groups, Teams, Outlook and Office editing work from day one. Translators don't learn a new tool, and IT doesn't run a separately secured system.
2. **Its permissions model is the strongest for pre-release content.** Group-based permissions, Purview sensitivity labels, sharing restrictions and the unified audit log cover confidential material without custom work.
3. **It meets the archive requirements well enough:** versioning with restore, a metadata schema implemented as content types and term-store columns, retention labels for long-term preservation, and search that handles Japanese.

**Trade-offs accepted:** less metadata flexibility than a dedicated DAM, and weaker records management than Alfresco. **Fallback:** Alfresco, if the archive later needs formal records management beyond Purview retention labels.

### How the prototype maps to SharePoint

The prototype in this repository (SQLite + FTS5 + Git + Node.js) is a **requirements-validation prototype**. It tests the metadata schema, multilingual search behavior, versioning workflow and role model before they get configured in the chosen platform.

| Prototype | SharePoint Online equivalent |
|---|---|
| `asset_type` table (glossary, style guide, script excerpt, UI strings) | Content types in the document library |
| `language`, `game` lookup tables | Managed metadata term sets (Language, Title) |
| `tag` / `asset_tag` | Enterprise keywords |
| `classification` (public / internal / restricted) | Sensitivity labels |
| `role` / `permission` (viewer / editor / admin) | Microsoft 365 groups mapped to Read / Edit / Full Control |
| `asset_version` + Git commits | Major versioning with version history and restore |
| `sha256` fixity per version | Retention labels + checksum audit (custom) |
| `audit_log` | Purview unified audit log |
| `Import-Assets.ps1` | SharePoint Migration Tool or PnP PowerShell (`Add-PnPFile` with `-Values` metadata) |
| FTS5 trigram index | Microsoft Search |

## 7. Lessons from the prototype that shape the configuration
- **Japanese search needs substring matching.** A word-based tokenizer (FTS5 `unicode61`) treated whole Japanese phrases as one token, so searching エルフ found only 3 of the 60 files that contain it. The prototype uses a trigram index plus a LIKE fallback for 1–2 character terms. In SharePoint, test Japanese queries during the pilot.
- **File names can't carry metadata reliably.** The sample import folder had names like `Style Guide - Japanese (FINAL v2).md`. Language and type have to be explicit fields, with "final"/"v2" handled by version history instead of the file name.
- **Restricted content must be invisible, not just locked.** The prototype returns "not found" for restricted assets, so their titles don't leak to vendors in search results. Configure SharePoint so restricted libraries are excluded from vendor search, not merely blocked on open.
