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
  // Where the date goes when no known layout matches, tried in order. Only
  // inside the description box: better to show nothing yet than to land
  // somewhere odd (like above the title) while the page is still rendering.
  const FALLBACK_ANCHORS = [
    'ytd-watch-metadata #description-inner',
    'ytd-watch-metadata #description',
  ];
  // Warn in the console if a watch page goes this many ticks (seconds)
  // without a known layout, so a YouTube redesign is easy to spot.
  const WARN_AFTER_TICKS = 5;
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

  // Known layouts of the description header ("170K views  8h ago  #tags"),
  // newest first. Each find() returns where our elements go and which of
  // YouTube's to hide, or null if the page doesn't match. A layout only
  // matches if its elements actually hold the numbers: YouTube renders both
  // layouts' elements and fills in one of them per video. When YouTube changes
  // its markup, add an entry here; anything unmatched falls back to a plain
  // label at the top of the description box. Never place our elements inside
  // an element whose children YouTube renders (see 'info spans').
  //   viewsBefore: our view count is inserted before this element
  //   dateBefore:  our date is inserted before this element
  //   viewsHide / dateHide: YouTube's elements we stand in for
  const LAYOUTS = [
    {
      // Dec 2026: separate #view-count and #date-text blocks with animated
      // digits, followed by #info holding only extras (location, hashtags).
      // On some videos these blocks stay empty and #info is used instead.
      name: 'view-count + date-text',
      find() {
        const container = document.querySelector('ytd-watch-metadata #info-container');
        const views = container?.querySelector(':scope > #view-count');
        const date = container?.querySelector(':scope > #date-text');
        if (!hasDigit(views) || !hasDigit(date)) return null;
        return {
          viewsBefore: container,
          viewsHide: [views],
          dateBefore: date,
          dateHide: [date],
        };
      },
    },
    {
      // Until Dec 2026: one #info line of spans "<views> <date> <extras...>"
      // with blank spacer spans in between. Our elements go outside #info:
      // YouTube re-renders it (e.g. on expanding the description) by reusing
      // its child spans by position, so a span of ours inside it would get
      // YouTube's text written into it, and YouTube's date would be lost.
      name: 'info spans',
      find() {
        const info = document.querySelector('ytd-watch-metadata #info-container > #info');
        if (!info) return null;
        const spans = [...info.children].filter((c) => c.tagName === 'SPAN');
        const [views, date] = spans.filter((s) => s.textContent.trim());
        if (!hasDigit(views) || !hasDigit(date)) return null;
        const gap = spans.slice(spans.indexOf(views) + 1, spans.indexOf(date));
        return {
          viewsBefore: info.parentElement,
          viewsHide: [views, ...gap],
          dateBefore: info,
          dateHide: [date],
        };
      },
    },
  ];

  function hasDigit(el) {
    return !!el && /\d/.test(el.textContent);
  }

  // Placement comes from the first matching layout. If several match (both
  // filled in at once), all of their views/date elements get hidden so
  // nothing shows twice.
  function findLayout() {
    const matches = LAYOUTS.map((layout) => ({ name: layout.name, ...layout.find() }))
      .filter((m) => m.dateBefore);
    if (!matches.length) return null;
    return {
      ...matches[0],
      name: matches.map((m) => m.name).join(' & '),
      viewsHide: matches.flatMap((m) => m.viewsHide),
      dateHide: matches.flatMap((m) => m.dateHide),
    };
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

  // Moves el right before ref, touching the DOM only if it isn't there yet
  // (so our own MutationObserver doesn't loop).
  function placeBefore(el, ref) {
    if (el.nextElementSibling !== ref) ref.before(el);
  }

  function getOrCreate(id, text) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('span');
      el.id = id;
    }
    if (el.textContent !== text) el.textContent = text;
    return el;
  }

  // Gives the view count the same typeface as the video title, read from the
  // page so it follows YouTube's font changes. Family alone isn't enough: the
  // title's condensed look comes from its width (font-stretch / "wdth"
  // variation), so copy those too. Size stays our own. content.css has
  // fallbacks for when the title isn't there.
  const TITLE_FONT_PROPS = {
    '--byd-title-font': 'font-family',
    '--byd-title-stretch': 'font-stretch',
    '--byd-title-variation': 'font-variation-settings',
    '--byd-title-weight': 'font-weight',
  };
  function matchTitleFont(el) {
    const title = document.querySelector('ytd-watch-metadata #title h1');
    if (!title) return;
    const style = getComputedStyle(title);
    for (const [variable, prop] of Object.entries(TITLE_FONT_PROPS)) {
      const value = style.getPropertyValue(prop);
      if (value && el.style.getPropertyValue(variable) !== value) {
        el.style.setProperty(variable, value);
      }
    }
  }

  function removeAll() {
    document.getElementById(DATE_ID)?.remove();
    document.getElementById(VIEWS_ID)?.remove();
    setHidden([]);
  }

  // Returns the matched layout's name, 'fallback', or null if nothing could
  // be placed yet.
  function render() {
    const videoId = currentVideoId();
    if (!videoId || shown.videoId !== videoId) {
      removeAll();
      return null;
    }

    const dateEl = getOrCreate(DATE_ID, shown.date);
    const layout = findLayout();
    if (layout) {
      // Replace "170K views 8h ago" with the full count on its own line and
      // the exact date starting the next one.
      dateEl.removeAttribute(STANDALONE_ATTR);
      placeBefore(dateEl, layout.dateBefore);
      const hide = [...layout.dateHide];
      if (shown.views) {
        const viewsEl = getOrCreate(VIEWS_ID, shown.views);
        const label = shown.views === '1' ? 'view' : 'views';
        if (viewsEl.dataset.label !== label) viewsEl.dataset.label = label;
        matchTitleFont(viewsEl);
        placeBefore(viewsEl, layout.viewsBefore);
        hide.push(...layout.viewsHide);
      } else {
        document.getElementById(VIEWS_ID)?.remove();
      }
      setHidden(hide);
      return layout.name;
    }

    // Unknown layout: leave YouTube's text alone and show the date as its own
    // label at the top of the description box. Re-checked every render, so
    // it moves into place once the box exists or a known layout appears.
    document.getElementById(VIEWS_ID)?.remove();
    setHidden([]);
    const anchor = FALLBACK_ANCHORS.map((s) => document.querySelector(s)).find(Boolean);
    if (!anchor) {
      dateEl.remove();
      return null;
    }
    dateEl.setAttribute(STANDALONE_ATTR, '');
    if (anchor.firstElementChild !== dateEl) anchor.prepend(dateEl);
    return 'fallback';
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
    checkLayout(render());
  }

  // Only counts ticks while the tab is visible: YouTube delays filling in the
  // description header in background tabs, which would otherwise look like
  // an unknown layout.
  let unknownTicks = 0;
  let unknownFor = null;
  let warnedFor = null;
  function checkLayout(result) {
    if (result !== 'fallback' || unknownFor !== shown.videoId) {
      unknownTicks = 0;
      unknownFor = shown.videoId;
    }
    if (result !== 'fallback' || document.hidden) return;
    if (++unknownTicks === WARN_AFTER_TICKS && warnedFor !== shown.videoId) {
      warnedFor = shown.videoId;
      console.warn(
        LOG_PREFIX,
        'description layout not recognised, showing the date as a plain label.',
        'YouTube probably changed its markup; see LAYOUTS in content.js.'
      );
    }
  }

  document.addEventListener('yt-navigate-finish', (e) => {
    navResponse = e.detail?.response?.playerResponse ?? null;
    misses = 0;
    tick();
  });

  setInterval(tick, 1000);
  tick();
})();
