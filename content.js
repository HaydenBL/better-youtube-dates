// Shows the exact upload date and full view count on YouTube watch pages.
//
// Runs in the page's own JS world (manifest "world": "MAIN") so it can read the
// player data YouTube already loaded, instead of scraping text or making a
// request per video.
(() => {
  'use strict';

  const DATE_ID = 'byd-date';
  const VIEWS_ID = 'byd-views';
  const LOG_PREFIX = '[Better YouTube Dates]';
  // Marks YouTube's own spans while ours stand in for them.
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

  // What's currently displayed: { videoId, date, views } with date and views
  // as display text (views is null when there's no fixed count, e.g. live).
  let shown = { videoId: null, date: null, views: null };
  let navResponse = null;
  let misses = 0;
  let fetchedFor = null;

  function currentVideoId() {
    if (location.pathname !== '/watch') return null;
    return new URLSearchParams(location.search).get('v');
  }

  // Returns { date, views } display text from a player response, or null if
  // the response is for a different video or lacks the date.
  function infoFromPlayerResponse(response, videoId) {
    const details = response?.videoDetails;
    if (details?.videoId !== videoId) return null;
    const mf = response.microformat?.playerMicroformatRenderer;
    if (!mf) return null;
    const live = mf.liveBroadcastDetails?.startTimestamp;
    const date = live
      ? formatDate(live, true)
      : formatDate(mf.publishDate || mf.uploadDate, false);
    if (!date) return null;
    // Live streams and upcoming premieres show "watching"/"waiting" counts
    // there instead of views, so leave those alone.
    const views = details.isLive || details.isUpcoming ? null : formatViews(details.viewCount);
    return { date, views };
  }

  function infoFromPage(videoId) {
    const candidates = [
      navResponse,
      document.getElementById('movie_player')?.getPlayerResponse?.(),
      window.ytInitialPlayerResponse,
    ];
    for (const response of candidates) {
      const info = infoFromPlayerResponse(response, videoId);
      if (info) return info;
    }
    return null;
  }

  async function infoFromApi(videoId) {
    const context = window.ytcfg?.get?.('INNERTUBE_CONTEXT');
    if (!context) throw new Error('INNERTUBE_CONTEXT not found');
    const res = await fetch('/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context, videoId }),
    });
    if (!res.ok) throw new Error(`player API returned ${res.status}`);
    return infoFromPlayerResponse(await res.json(), videoId);
  }

  function formatDate(value, isTimestamp) {
    if (!value) return null;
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

  function formatViews(value) {
    const count = Number(value);
    if (!value || !Number.isFinite(count)) return null;
    return count.toLocaleString();
  }

  // The description's info line is "<views> <relative date> <extras...>", one
  // span each with blank spans in between. Returns those spans plus the blanks
  // between views and date, or null if the line doesn't look like that.
  function findInfoLine() {
    const info = document.querySelector('ytd-watch-metadata #info-container #info');
    if (!info) return null;
    const spans = [...info.children].filter(
      (c) => c.tagName === 'SPAN' && c.id !== DATE_ID && c.id !== VIEWS_ID
    );
    const [views, relative] = spans.filter((s) => s.textContent.trim());
    if (!relative || !/\d/.test(relative.textContent)) return null;
    const gap = spans.slice(spans.indexOf(views) + 1, spans.indexOf(relative));
    return { views, relative, gap };
  }

  // Hides exactly the given elements, un-hiding anything hidden earlier.
  function setHidden(elements) {
    for (const el of document.querySelectorAll(`[${HIDDEN_ATTR}]`)) {
      if (!elements.includes(el)) el.removeAttribute(HIDDEN_ATTR);
    }
    for (const el of elements) {
      if (!el.hasAttribute(HIDDEN_ATTR)) el.setAttribute(HIDDEN_ATTR, '');
    }
  }

  // Puts our span right before YouTube's, styled with its classes.
  function standIn(ours, theirs, text) {
    if (ours.nextElementSibling !== theirs) theirs.before(ours);
    if (ours.className !== theirs.className) ours.className = theirs.className;
    if (ours.textContent !== text) ours.textContent = text;
  }

  function getOrCreate(id) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('span');
      el.id = id;
    }
    return el;
  }

  function render() {
    const videoId = currentVideoId();
    if (!videoId || shown.videoId !== videoId) {
      document.getElementById(DATE_ID)?.remove();
      document.getElementById(VIEWS_ID)?.remove();
      setHidden([]);
      return;
    }

    const dateEl = getOrCreate(DATE_ID);
    const line = findInfoLine();
    if (line) {
      // Replace "87K views 13d ago" with the full count on its own line and
      // the exact date starting the next one.
      dateEl.removeAttribute(STANDALONE_ATTR);
      standIn(dateEl, line.relative, shown.date);
      if (shown.views) {
        const viewsEl = getOrCreate(VIEWS_ID);
        standIn(viewsEl, line.views, shown.views);
        const label = shown.views === '1' ? 'view' : 'views';
        if (viewsEl.dataset.label !== label) viewsEl.dataset.label = label;
        setHidden([line.views, ...line.gap, line.relative]);
      } else {
        document.getElementById(VIEWS_ID)?.remove();
        setHidden([line.relative]);
      }
    } else if (!dateEl.isConnected) {
      // Unknown layout: show the date as its own label instead.
      document.getElementById(VIEWS_ID)?.remove();
      setHidden([]);
      const anchor = ANCHORS.map((s) => document.querySelector(s)).find(Boolean);
      if (!anchor) return; // Page not rendered yet; try again next tick.
      dateEl.className = '';
      dateEl.setAttribute(STANDALONE_ATTR, '');
      dateEl.textContent = shown.date;
      anchor.prepend(dateEl);
    }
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

  function tick() {
    observeMetadata();
    const videoId = currentVideoId();
    if (videoId && shown.videoId !== videoId) {
      const info = infoFromPage(videoId);
      if (info) {
        shown = { videoId, ...info };
        misses = 0;
      } else if (++misses >= FETCH_AFTER_MISSES && fetchedFor !== videoId) {
        fetchedFor = videoId;
        infoFromApi(videoId)
          .then((fetched) => {
            if (fetched && currentVideoId() === videoId) {
              shown = { videoId, ...fetched };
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
