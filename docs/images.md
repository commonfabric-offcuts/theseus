# Images while writing

How an image gets into a reply or a new message on the topic page and in the
Reader (`web/image-pick.mjs`, `web/reader.mjs`, `web/inline-composer.mjs`). A
Notebook card takes an image the same ways, pasted, dropped or picked with
`#img`, and shows it under its words ([decks.md](decks.md#images-in-a-card)).
Every way in ends in the same place: the image goes through `Uploads`
(`web/uploads.mjs`), with the same limits, device copy and confirmation as a
file chosen with Add image.

## Four ways in

- **Paste.** An image pasted into the writing is added, as before.
- **Add image** opens the file picker.
- **Paste image.** Where the browser can say, without asking, that the
  clipboard holds an image, the button reads Paste image, and a press adds
  that image; Choose file beside it still opens the picker. The page asks only
  Chrome and Edge, and only when the writing or the window takes focus: it
  calls `navigator.permissions.query({name: 'clipboard-read'})` and reads the
  clipboard only when the person has already granted that permission. It never
  asks for the permission itself. Safari, Firefox and every browser on iPhone
  and iPad read the clipboard only inside a press and show their own Paste
  button, so there the button always reads Add image; on an iPhone or iPad,
  press and hold in the writing and tap Paste.
- **#img.** Typing `#img` at the start of a line or after a space opens a short
  list under the writing of the topic's recent images. Letters typed straight
  after it (`#imgchart`) narrow the list by name. ↑ ↓ move through it, Return
  or Tab picks, Escape closes it, and a tap or click picks one; the writing
  keeps focus throughout. The choice ↑ ↓ reach comes into view by the one rule
  for what the keys select (docs/interaction.md). Picking takes the `#img` words out of the writing as
  one edit Undo puts back, reads the image's verified bytes through the message
  that carries it, and adds them as a pasted image: a copy of its own in this
  reply, so an image someone else sent can be used as it is.

## Thumbnails

Each image in a composer is a small thumbnail in the strip above the field,
at every width (docs/reader.md). It holds its place before it loads, and one
with nothing to show gives its place to the image's name. It uses the file as
chosen while it is in memory, else the copy saved on this device, else the
verified original read back from Theseus (`Uploads.preview`). Each image in
the #img list has one too, read through its message. Reads take turns
(`readInTurn`). A picked image goes ahead of thumbnails that have yet to start.
A thumbnail whose row has gone skips its read.

Large JPEGs and still PNGs use a display copy sized for their painted area and
the device pixel ratio. Layout uses the original image dimensions and density
before the first copy, and a larger surface can get a larger copy. The decode
that makes a copy takes a turn in the same queue. Nearby smaller sizes can
reuse their copy while a larger collapse releases it. The page keeps the original
bytes for opening and releases them once the last thumbnail using them leaves.
Animated formats and originals already within the display size use their
original bytes. The Reader's Open button can read directly and may meet a busy
refusal while thumbnails load.

Pictures also show in the message's card once it comes near the window.
Pictures from people use the available width, and agents' pictures use small
squares. These reads queue behind the composer's. See
[Images in a card](topic-reading.md#images-in-a-card-474) for the layout.

A narrower row, on a phone, shows no thumbnail. Beside one, the row's words
would have so little room that their lines change as Check confirmation or
Retry upload comes in before Remove, and the row would grow or shrink under a
finger; without one, the row lays out as it did before thumbnails.

## Opening images

A message image opens in a floating window on a desktop with a fine pointer.
This works from a message or its Reader, a cover, Files, and an agent’s Outputs.
A phone or coarse pointer opens the full-screen image page. The image canvas
spans the viewport with the title and actions above it. **Actual size**
appears if the picture was scaled to fit. Scroll the picture to see the rest,
and choose **Fit** to see the whole picture again. Command-click,
Ctrl-click, Shift-click, Option-click, and middle-click open that page in a
new tab. The image address
names its attachment and message, which the viewer checks before showing bytes.
A picture inside an active composer sheet opens in a new tab, leaving the
composer open with its writing.

Click the window’s header to fold or unfold it. Drag the header to move it and
drag the lower-right grip to change its width and height independently.
A press raises the window, and the page
remembers its size, position and fold. Double-click the picture to switch
between **Fit** (0) and **Screen size** (1). Drag a zoomed picture to pan it.
Use + or − to zoom. Choose **Fit** to see the whole picture. Choose it again
to fit the picture in a window that fills the available viewport. The height
button restores the previous window size.

**Copy image** puts a PNG on the clipboard. On an agent’s public picture,
**Ask for update** posts a reply naming the picture and asking its author
for a new drawing. The window closes when the reply is confirmed. Reopen
the image in this browser to see waiting dots while the request is open.
The **⋯** menu includes these actions, copying the link, downloading,
opening a new tab and returning to the source with **Open message**.

Notebook cards expand their images in place. Pictures being added to writing
can still open in a separate tab. In `#img`, pressing the row’s words or using
the writing’s arrows and Return adds a copy. Pressing a composer thumbnail
also opens its choices in place for Remove, confirmation and retry.
See [Notebook Cards](decks.md) for expansion, link and focus behavior.

`tests/floating_image_windows_710_native.mjs` checks image windows and fallback
navigation with real pointer gestures. `tests/thumbnail_open_native.mjs` covers
images in the composers, including ready, uploading, refused device save,
confirmation, retry, download, read-only, empty and refused reads.

## The view: `topic_images`

`topic_images {topic_id, limit?}` lists the images a writer may pick in a
topic, newest first: those carried by the newest 200 messages the reader may
see in the topic and, for a topic in an outcome, in that outcome's
conversation when the reader may read it. A whisper's images show only to its
two people. Each image is listed once, with the newest message that carries
it:

    {instance_id, topic_id, topics: [topic ids read], window: 200,
     items: [{source_ref: {kind: "message", id}, topic_id, author_id, sent_ms,
              attachment: {id, name, content_type, size_bytes, sha256, inline}}]}

`limit` is 1 to 50 (default 24). Only verified inline images (PNG, JPEG, GIF,
WebP) are listed. The window bounds the read however long the topic is, so an
image older than the newest 200 messages is not offered. A reader who may not
read the topic is refused as for `topic`.

The Files rail uses `include_files: true` with `limit` up to 24. Here the view
reads only the requested topic. Inline images and PDFs still use the
200-message window, and other files come from its newest 50 readable messages.
Other files set `download: true` and open their source message. The rail
orders the newest eligible carrier of each file by its sent time. Each row
for a person includes `file_tag_labels`, a list of that reader's full tag
names. Agents get neither labels nor counts. If all rows cannot fit within
the response size limit, the rail gets the newest whole rows with their full
labels. The picker reads assignment revisions with its existing tag-name
request.
