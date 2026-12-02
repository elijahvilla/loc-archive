# English Source-Text Style Guide (sample)

Prototype reference document for the loc-archive demo. Written for this project; not an official guide for any game. It covers how source text should be written so it translates well.

## Writing for translation
- One idea per string. Don't build sentences from fragments ("You have" + n + "units"): word order differs by language. Use one string with a placeholder: "You have {count} units."
- Name placeholders ({unit_name}, not %s) and add a translator comment saying what fills them.
- Give each short or ambiguous string a context (msgctxt), for example "Open" as a menu verb vs. "Open" as a door state.
- Avoid idioms and wordplay unless translators get a note explaining the intent.

## Terms
- Use glossary terms exactly. New game terms go into the glossary before they ship in strings.
- Keep character name spellings identical across all text.

## Formatting
- Sentence case for menus and buttons ("New game").
- No hard-coded line breaks in UI strings. Let the UI wrap text.

## Review checklist
1. Every placeholder is named and commented.
2. Ambiguous strings have context.
3. Glossary terms are used.
4. No sentence is built from concatenated fragments.
