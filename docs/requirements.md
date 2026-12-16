# Localization reference archive: requirements and platform evaluation

Scope: choose a platform for a localization team's reference archive of glossaries, style guides, past scripts, UI-string sheets and character notes. It has to handle organization, retrieval, version control, governance and long-term preservation.

Method: write stakeholder personas, turn them into 15 weighted requirements, and score three platforms from their public documentation on a 1 to 5 scale. Then compute a weighted total and run a sensitivity check.

Assumption: the organization already uses Microsoft 365, including Outlook, Teams and Entra ID sign-in. If it doesn't, requirement 7 and part of 12 change, and the scoring should be rerun.

This is a student evaluation based on vendor documentation and hands-on prototyping, not a vendor bake-off with production pilots. A pilot library with real users should validate it before any purchase.

## 1. Stakeholders

| Persona | Who | Needs | Pain today |
|---|---|---|---|
| Translator / vendor | In-house or contracted translator working one language | Find the approved term or a past line fast, in their own language, and trust it's the current version | Searching shared drives by file name; several "FINAL v2" copies |
| Localization editor / lead | Owns the glossary and style guide for a language | Publish updates, see what changed and who changed it, retire old versions | No change history; edits overwrite each other |
| Localization producer | Plans releases across languages | Know which references exist per title and language; control who sees pre-release material | Pre-release scripts emailed or copied to open folders |
| IT / systems admin | Runs the platform | Single sign-on, permissions by group, low maintenance, backups | Another system to patch and secure |
| Legal / compliance | Protects unannounced content | Restrict and audit access to confidential material; retention rules | No audit trail of who opened what |

## 2. Requirements and weights

Weights sum to 100. Priority uses MoSCoW: M is must, S is should, C is could.

| # | Requirement | Priority | Weight |
|---|---|---|---|
| 1 | Full-text search across document content, including Japanese, which has no word spacing | M | 8 |
| 2 | Structured metadata (title, language, asset type, game, version) with a managed taxonomy | M | 8 |
| 3 | Version history with compare and restore | M | 8 |
| 4 | Granular role-based permissions by group, library, folder and item | M | 9 |
| 5 | Controls for confidential pre-release material: labels, sharing limits, DLP | M | 8 |
| 6 | Audit logging of views and changes | S | 6 |
| 7 | Integration with Microsoft 365 (Teams, Outlook, Office editing) and single sign-on | M | 9 |
| 8 | Long-term preservation: retention policies, records declaration, fixity | S | 7 |
| 9 | Bulk migration from Windows file shares with metadata | S | 6 |
| 10 | Ease of use for non-technical translators | S | 7 |
| 11 | Multilingual interface and full Unicode support | S | 5 |
| 12 | Low administration overhead and no new infrastructure to run | S | 6 |
| 13 | Licensing cost | C | 4 |
| 14 | Scalability and storage | C | 4 |
| 15 | API and workflow automation | C | 5 |
| | Total | | 100 |

## 3. Platforms evaluated

SharePoint Online (Microsoft 365) has document libraries, content types and site columns, a managed metadata term store, major and minor versioning, Microsoft Purview (sensitivity labels, retention labels, audit, DLP), Microsoft Search, the Graph API and Power Automate.

ResourceSpace is open-source digital asset management focused on media assets. It has metadata fields, collections, user groups and permissions, and it is self-hosted on PHP and MySQL or hosted by the vendor.

Alfresco (Hyland) is enterprise content management with content models, Solr or Elasticsearch search, versioning, records management through Governance Services, and REST and CMIS APIs. It comes as a self-hosted Community edition or as Enterprise and cloud editions.

## 4. Scoring matrix

A score of 1 is a poor fit, 3 is adequate, and 5 is excellent. The weighted score is weight times score, with a maximum of 500.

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
| | Weighted total (of 500) | | 447 | 306 | 367 |
| | Percent of maximum | | 89.4% | 61.2% | 73.4% |

### Scoring notes

Search (1): all three search document content. Japanese needs a tokenizer that handles unspaced text. SharePoint and Alfresco, through Solr or Elasticsearch language analyzers, handle it. ResourceSpace indexes metadata well, but its full-text indexing of document content is more limited.

Metadata (2): ResourceSpace and Alfresco were built around rich metadata models. SharePoint's content types and term store cover this project's schema (see section 6) but are less flexible for nested models.

Confidential material (5): SharePoint inherits Purview sensitivity labels, conditional access and external-sharing limits from the tenant. With the other two, someone has to build and secure these controls separately.

Preservation (8): Alfresco's records management is the strongest. SharePoint's retention labels and records declaration cover the stated need. None of the three replaces a format-preservation plan with open formats and checksums. The prototype models that with a SHA-256 checksum per version.

Ease of use (10): translators already use Office and Teams. Alfresco's interface has the steepest learning curve of the three.

Cost (13): scored on the added cost to an organization that already licenses Microsoft 365. ResourceSpace is open source but still needs hosting and admin time.

## 5. Sensitivity check

| Scenario | SharePoint Online | ResourceSpace | Alfresco |
|---|---|---|---|
| Weighted (above) | 89.4% | 61.2% | 73.4% |
| Equal weights (average score) | 4.47 | 3.13 | 3.67 |
| Rows 7 and 12 removed (org without M365) | 87.5% | 67.1% | 79.3% |

SharePoint ranks first in every scenario. Alfresco gets closest when Microsoft 365 integration is removed, which makes it the fallback.

## 6. Recommendation

Use SharePoint Online as the localization reference archive, for three reasons.

1. It fits the existing Microsoft 365 environment. Sign-in, groups, Teams, Outlook and Office editing work from day one. Translators don't learn a new tool, and IT doesn't run a separately secured system.
2. Its permissions model is the strongest for pre-release content. Group-based permissions, Purview sensitivity labels, sharing restrictions and the unified audit log cover confidential material without custom work.
3. It meets the archive requirements. It has versioning with restore, a metadata schema built from content types and term-store columns, retention labels for long-term preservation, and search that handles Japanese.

The trade-offs are less metadata flexibility than a dedicated asset management system and weaker records management than Alfresco. Alfresco is the fallback if the archive later needs formal records management beyond Purview retention labels.

### How the prototype maps to SharePoint

The prototype in this repository uses SQLite, FTS5, Git and Node.js to validate the requirements. It tests the metadata schema, multilingual search, versioning workflow and role model before anyone configures them in the chosen platform.

| Prototype | SharePoint Online equivalent |
|---|---|
| `asset_type` table (glossary, style guide, script excerpt, UI strings) | Content types in the document library |
| `language`, `game` lookup tables | Managed metadata term sets (Language, Title) |
| `tag` / `asset_tag` | Enterprise keywords |
| `classification` (public / internal / restricted) | Sensitivity labels |
| `role` / `permission` (viewer / editor / admin) | Microsoft 365 groups mapped to Read / Edit / Full Control |
| `asset_version` and Git commits | Major versioning with version history and restore |
| `sha256` checksum per version | Retention labels and a custom checksum audit |
| `audit_log` | Purview unified audit log |
| `Import-Assets.ps1` | SharePoint Migration Tool or PnP PowerShell (`Add-PnPFile` with `-Values` metadata) |
| FTS5 trigram index | Microsoft Search |

## 7. Lessons from the prototype that shape the configuration

Japanese search needs substring matching. A word-based tokenizer (FTS5 `unicode61`) treated whole Japanese phrases as one token, so a search for エルフ found only 3 of the 60 files that contain it. The prototype uses a trigram index plus a LIKE fallback for terms of one or two characters. Test Japanese queries during the SharePoint pilot.

File names can't carry metadata reliably. The sample import folder had names like `Style Guide - Japanese (FINAL v2).md`. Language and type have to be explicit fields, and version history should replace "final" and "v2" in file names.

Restricted content must be invisible, not just locked. The prototype returns "not found" for restricted assets, so their titles don't reach vendors through search results. Configure SharePoint to exclude restricted libraries from vendor search, not only block them when opened.
