// Shows the exact upload date on YouTube watch pages.
//
// Runs in the page's own JS world (manifest "world": "MAIN") so it can read the
// player data YouTube already loaded, instead of scraping text or making a
// request per video.
(() => {
  'use strict';

  const ELEMENT_ID = 'byd-date';
  const LOG_PREFIX = '[Better YouTube Dates]';
  // Marks YouTube's relative date span while the exact date stands in for it.
  const HIDDEN_ATTR = 'data-byd-hidden';
  // Marks the date when shown as a separate label (fallback layout).
  const STANDALONE_ATTR = 'data-byd-standalone';
  // Places to put the date, tried in order. If YouTube renames one, the next
  // one still works.
  const ANCHORS = [
    'ytd-watch-metadata #info-container',
    'ytd-watch-metadata #description-inner',
    'ytd-watch-metadata #title',
  ];
  // Ticks without local data before falling back to one network request.
  const FETCH_AFTER_MISSES = 3;

  let shown = { videoId: null, text: null };
  let navResponse = null;
  let misses = 0;
  let fetchedFor = null;

  function currentVideoId() {
    if (location.pathname !== '/watch') return null;
    return new URLSearchParams(location.search).get('v');
  }

  // Returns the date string from a player response, or null if the response
  // is for a different video or lacks the data.
  function dateFromPlayerResponse(response, videoId) {
    if (!response || response.videoDetails?.videoId !== videoId) return null;
    const mf = response.microformat?.playerMicroformatRenderer;
    if (!mf) return null;
    const live = mf.liveBroadcastDetails?.startTimestamp;
    if (live) return { value: live, isTimestamp: true };
    const date = mf.publishDate || mf.uploadDate;
    return date ? { value: date, isTimestamp: false } : null;
  }

  function dateFromPage(videoId) {
    const candidates = [
      navResponse,
      document.getElementById('movie_player')?.getPlayerResponse?.(),
      window.ytInitialPlayerResponse,
    ];
    for (const response of candidates) {
      const date = dateFromPlayerResponse(response, videoId);
      if (date) return date;
    }
    return null;
  }

  async function dateFromApi(videoId) {
    const context = window.ytcfg?.get?.('INNERTUBE_CONTEXT');
    if (!context) throw new Error('INNERTUBE_CONTEXT not found');
    const res = await fetch('/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context, videoId }),
    });
    if (!res.ok) throw new Error(`player API returned ${res.status}`);
    return dateFromPlayerResponse(await res.json(), videoId);
  }

  function format({ value, isTimestamp }) {
    // publishDate is the uploader's calendar date (sometimes with a time and
    // offset attached). Use the date part as-is so it isn't shifted a day by
    // timezone conversion. Live start times are real instants, so show those
    // in local time.
    const options = { year: 'numeric', month: 'short', day: 'numeric' };
    let date;
    if (isTimestamp) {
      date = new Date(value);
    } else {
      date = new Date(value.slice(0, 10) + 'T00:00:00Z');
      options.timeZone = 'UTC';
    }
    return isNaN(date) ? null : date.toLocaleDateString(undefined, options);
  }

  // The description's info line is "<views> <relative date> <extras...>", one
  // span each (blank spans in between). Returns the relative date span, or
  // null if the line doesn't look like that.
  function findRelativeDateSpan() {
    const info = document.querySelector('ytd-watch-metadata #info-container #info');
    if (!info) return null;
    const spans = [...info.children].filter(
      (c) => c.tagName === 'SPAN' && c.id !== ELEMENT_ID && c.textContent.trim()
    );
    const span = spans[1];
    return span && /\d/.test(span.textContent) ? span : null;
  }

  function unhideRelativeDates() {
    for (const span of document.querySelectorAll(`[${HIDDEN_ATTR}]`)) {
      span.removeAttribute(HIDDEN_ATTR);
    }
  }

  function render() {
    const videoId = currentVideoId();
    let el = document.getElementById(ELEMENT_ID);
    if (!videoId || shown.videoId !== videoId || !shown.text) {
      el?.remove();
      unhideRelativeDates();
      return;
    }
    if (!el) {
      el = document.createElement('span');
      el.id = ELEMENT_ID;
    }

    const relative = findRelativeDateSpan();
    if (relative) {
      // Replace YouTube's "13d ago" with the exact date, styled like it.
      if (el.nextElementSibling !== relative) relative.before(el);
      if (el.className !== relative.className) el.className = relative.className;
      el.removeAttribute(STANDALONE_ATTR);
      if (!relative.hasAttribute(HIDDEN_ATTR)) relative.setAttribute(HIDDEN_ATTR, '');
    } else if (!el.isConnected) {
      // Unknown layout: show the date as its own label instead.
      unhideRelativeDates();
      const anchor = ANCHORS.map((s) => document.querySelector(s)).find(Boolean);
      if (!anchor) return; // Page not rendered yet; try again next tick.
      el.className = '';
      el.setAttribute(STANDALONE_ATTR, '');
      anchor.prepend(el);
    }
    if (el.textContent !== shown.text) el.textContent = shown.text;
  }

  // YouTube re-renders the info line (e.g. when the description is expanded),
  // which brings "13d ago" back. Re-apply right away instead of on the next
  // tick so it doesn't flicker.
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      render();
    });
  }
  const observer = new MutationObserver(scheduleRender);
  let observed = null;
  function observeMetadata() {
    const metadata = document.querySelector('ytd-watch-metadata');
    if (metadata && metadata !== observed) {
      observer.disconnect();
      observer.observe(metadata, { childList: true, subtree: true, characterData: true });
      observed = metadata;
    }
  }

  function show(videoId, date) {
    const text = date && format(date);
    if (text) shown = { videoId, text };
  }

  function tick() {
    observeMetadata();
    const videoId = currentVideoId();
    if (videoId && shown.videoId !== videoId) {
      const date = dateFromPage(videoId);
      if (date) {
        show(videoId, date);
        misses = 0;
      } else if (++misses >= FETCH_AFTER_MISSES && fetchedFor !== videoId) {
        fetchedFor = videoId;
        dateFromApi(videoId)
          .then((d) => {
            if (currentVideoId() === videoId) {
              show(videoId, d);
              render();
            }
          })
          .catch((err) => console.warn(LOG_PREFIX, 'could not get date:', err));
      }
    }
    render();
  }

  document.addEventListener('yt-navigate-finish', (e) => {
    navResponse = e.detail?.response?.playerResponse ?? null;
    misses = 0;
    tick();
  });

  setInterval(tick, 1000);
  tick();
})();
