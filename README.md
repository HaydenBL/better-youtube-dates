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

If the date stops appearing, open DevTools on the watch page and look for
`[Better YouTube Dates]` warnings, then check whether the selectors in `ANCHORS`
still exist.
