# Files PDF preview

PDF tiles in the Files rail, messages and Notebook pages open a new tab
through a same-origin form POST to `/api/media/pdf-preview`. The form carries
the current session proof, instance ID, media ID, expected SHA-256 and the
source. A message source sends `message_id`. A Notebook source sends
`page_id` and `page_revision`. The preview requires the configured Host and
exact Origin. The bearer stays out of the URL, and the new tab releases its
opener before navigation.

Core reads the attachment through the message or exact Notebook revision
access check. Only
exact captured bytes with an `application/pdf` descriptor, a recognized PDF
version header and a trailing PDF EOF marker qualify for inline preview.
Existing PDFs qualify after the same checks. The stored image-inline flag
keeps its current meaning. Other non-image downloads retain attachment
disposition.

The response retains the shared media sandbox CSP, frame denial, no-referrer,
nosniff and no-store. PDF bytes go directly to the browser's native viewer.
