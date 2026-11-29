# Move to topic draws its own glyph

The Move to topic menu entry uses the selected move glyph. Start new keeps its distinct glyph.

Move to topic… uses the chosen 24-unit folder-and-right-arrow drawing named movetopic, with default1.8 stroke, round joins/caps, currentColor and aria-hidden. Add it beside moveto in glyphs.mjs. Change only the shared Move to topic descriptor in app.mjs; card, dossier and Reader consume that same descriptor. Start new/Start a topic keep topic; pipeline section moves keep moveto. Existing action, eligibility, accessible words and keyboard owners remain authoritative. No Core/schema/guarded-path change is planned; source paths decide classification.

Retain the independently supplied drawing in the existing approved menu-glyph catalog and its label map. Add one narrow behavior check to the existing message-menu tests: feed/dossier/Reader and phone/laptop use movetopic, keep topic for starting, and invoke exactly the existing move owner. Existing catalog checks exercise drawing, stroke and accessibility.

Native verification opens the card, dossier and Reader menus, checks the two distinct glyphs, enters the existing Move to topic picker and dismisses it without moving the topic.
