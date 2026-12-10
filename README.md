# Better YouTube Dates

A tiny Chrome extension for YouTube watch pages: replaces "87K views 13 days ago"
with the full view count on its own line and the exact upload date (e.g.
"Mar 4, 2025") below it. No permissions, no popup, no tracking.

## Install

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick this folder.
3. Disable any other upload-date extension so the two don't conflict.

After editing the files, click the reload icon on the extension's card and
refresh the YouTube tab.

## How it works

`content.js` runs inside the YouTube page itself and reads the date from player
data YouTube has already loaded (`microformat.playerMicroformatRenderer`). It
uses, in order: the data from the latest in-app navigation, the player's
current response, and the initial page data. Only if none of those have the
date after a few seconds does it make a single request to YouTube's player API.
For live streams and premieres it shows the stream start time.

The data (date, view count) and the placement are separate. The data comes
from YouTube's own player data, which rarely changes. Only the placement
depends on YouTube's page markup.

## When YouTube changes its layout

Placement is driven by the `LAYOUTS` list in `content.js`. Each entry finds
YouTube's views and date elements for one known markup. A layout only counts
as a match if those elements actually contain digits, because YouTube often
renders several layouts' elements and fills in just one per video. If more than
one matches, all of their views/date elements are hidden so nothing shows
twice.

If no layout matches, nothing of YouTube's is hidden: the date appears as a
plain label at the top of the description box, and after a few seconds the
console shows a `[Better YouTube Dates] description layout not recognised`
warning. To fix it:

1. Right-click YouTube's "170K views" text and choose **Inspect**.
2. Find the elements holding the views and the relative date.
3. Add a new entry at the top of `LAYOUTS` that finds them (copy an existing
   one), and reload the extension.
