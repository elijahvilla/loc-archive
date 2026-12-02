# Japanese Localization Style Guide (sample)

Prototype reference document for the loc-archive demo. Written for this project; not an official guide for any game.

## Voice and register
- Narration and UI: plain, polite **です／ます** form in tutorials and system messages; plain form (だ／である) is acceptable in item and unit descriptions when space is tight.
- Character dialogue follows the character sheet. Royalty and elders may use formal or archaic speech; keep each character's first-person pronoun (私, 俺, 僕, わし) consistent across a whole title.

## Characters and punctuation
- Use full-width punctuation: 、。「」『』！？
- Use 「」 for spoken lines and 『』 for titles and quotes inside quotes.
- Numbers: half-width digits (1, 20, 300). Use full-width only when vertical layout requires it.
- Do not put spaces between Japanese words. One half-width space is allowed between Japanese text and an untranslated Latin name (for example, Konrad を).
- Ellipsis: use two 3-dot leaders (……) for pauses in dialogue.

## Names and terms
- Unit and ability names must match the approved glossary exactly. If a term is missing, raise a glossary request instead of inventing a new rendering.
- Proper nouns left in Latin script must match the English source spelling exactly.
- Katakana long vowels: keep the ー (for example, サーバー, プレイヤー).

## UI constraints
- Buttons: 8 full-width characters or fewer where possible.
- Avoid line breaks that split a word or particle from the word before it.

## Review checklist
1. Glossary terms match.
2. Register matches the speaker.
3. Punctuation is full-width.
4. Text fits the UI and no placeholders were removed ({name}, %d).
