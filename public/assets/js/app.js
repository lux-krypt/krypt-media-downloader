// KRYPT MEDIA DOWNLOADER — frontend
// The page calls the KRYPT MEDIA API directly at the base URL
// from assets/js/config.js (window.KRYPT_CONFIG.apiBaseUrl,
// production default https://krypt-media-api.onrender.com).
// The API is public and keyless with CORS "*" — no API key is
// sent, and there is no same-origin proxy any more. A
// localStorage override ("krypt_api_base") or a ?api= query
// parameter can point the page at another API for local
// testing. Extraction runs server-side with yt-dlp; the browser
// never calls platform sites directly. Results are only shown
// when the API returns real media — never a fake result or
// fabricated download link.
(function () {
  'use strict';

  // ——— Backend location ———
  function resolveApiBase() {
    var base = '';
    if (window.KRYPT_CONFIG && window.KRYPT_CONFIG.apiBaseUrl) {
      base = String(window.KRYPT_CONFIG.apiBaseUrl);
    }
    try {
      var stored = window.localStorage.getItem('krypt_api_base');
      if (stored) base = stored;
    } catch (e) { /* storage unavailable — ignore */ }
    try {
      var param = new URLSearchParams(window.location.search).get('api');
      if (param) base = param;
    } catch (e) { /* ignore */ }
    return base.replace(/\/+$/, '');
  }
  var API_BASE = resolveApiBase();
  function apiUrl(path) { return API_BASE + path; }

  // Mixed content: an https page may not call an http backend.
  function mixedContentBlocked() {
    return window.location.protocol === 'https:'
      && /^http:/i.test(API_BASE);
  }
  function mixedContentMessage() {
    return 'This page is served over HTTPS but the backend URL is plain '
      + 'HTTP, so the browser blocks the connection. The backend must '
      + 'also be served over HTTPS — see the Hosting section of the README.';
  }

  var form = document.getElementById('dl-form');
  var input = document.getElementById('media-url');
  var urlWrap = document.getElementById('url-wrap');
  var chip = document.getElementById('platform-chip');
  var pasteBtn = document.getElementById('paste-btn');
  var errorBox = document.getElementById('form-error');
  var dlBtn = document.getElementById('download-btn');
  var resultArea = document.getElementById('result-area');
  var loadingEl = document.getElementById('result-loading');
  var cardEl = document.getElementById('result-card');
  var errorEl = document.getElementById('result-error');
  var errorMsg = document.getElementById('error-message');
  var mediaBox = document.getElementById('result-media');
  var platformEl = document.getElementById('result-platform');
  var titleEl = document.getElementById('result-title');
  var metaEl = document.getElementById('result-meta');
  var formatList = document.getElementById('format-list');
  var selectionSummary = document.getElementById('selection-summary');
  var progressEl = document.getElementById('progress');
  var progressFill = document.getElementById('progress-fill');
  var statusEl = document.getElementById('status');
  var doneSummary = document.getElementById('done-summary');
  var getBtn = document.getElementById('get-btn');
  var retryBtn = document.getElementById('retry-btn');
  var platformRow = document.getElementById('platform-row');

  var current = null;      // last /api/extract response
  var selectedItem = 0;    // index into current.items
  var selectedFormat = null;
  var lastAction = 'extract'; // 'extract' or 'download' — drives Retry

  // Client-side detection is only for the little chip next to the
  // input; the server is authoritative.
  var HOSTS = [
    [/youtu\.?be/, 'YouTube'], [/tiktok\.com/, 'TikTok'],
    [/instagram\.com/, 'Instagram'], [/facebook\.com|fb\.watch/, 'Facebook'],
    [/twitter\.com|x\.com/, 'X'], [/pinterest\.com|pin\.it/, 'Pinterest'],
    [/reddit\.com|redd\.it/, 'Reddit'], [/snapchat\.com/, 'Snapchat'],
    [/vimeo\.com/, 'Vimeo'], [/dailymotion\.com|dai\.ly/, 'Dailymotion'],
  ];
  function detectClient(url) {
    var u = (url || '').toLowerCase();
    for (var i = 0; i < HOSTS.length; i++) {
      if (HOSTS[i][0].test(u)) return HOSTS[i][1];
    }
    return null;
  }

  function show(el) {
    [loadingEl, cardEl, errorEl].forEach(function (n) { n.hidden = true; });
    if (el) el.hidden = false;
  }
  function showError(msg) {
    errorBox.textContent = msg || '';
    errorBox.classList.toggle('show', !!msg);
    urlWrap.classList.toggle('error', !!msg);
  }
  function setStatus(msg, ok) {
    statusEl.textContent = msg || '';
    statusEl.classList.toggle('success', !!ok);
  }
  function fail(msg) {
    errorMsg.textContent = msg;
    resultArea.hidden = false;
    show(errorEl);
    setStatus('');
  }
  function fmtDuration(s) {
    if (!s && s !== 0) return '';
    var m = Math.floor(s / 60), sec = Math.round(s % 60);
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  }

  // ——— Format display ———
  // Every format the API returns carries id, label, ext, type,
  // width, height, filesize and filesizeLabel. The label is the
  // resolution ("1080p", "Best quality", "Audio only (MP3)").
  // File size is shown only from filesizeLabel; when the API
  // gives none, we say so — sizes are never invented or estimated.
  function typeLabel(t) {
    if (t === 'audio') return 'Audio';
    if (t === 'image') return 'Image';
    return 'Video';
  }
  function formatParts(f) {
    var ext = (f.ext || '').toUpperCase();
    var sub = ext ? ext + ' · ' + typeLabel(f.type) : typeLabel(f.type);
    return {
      label: f.label || (f.height ? f.height + 'p' : 'Best quality'),
      sub: sub,
      size: f.filesizeLabel || 'Size unavailable'
    };
  }
  function downloadLabel(f) {
    if (f.type === 'audio') return 'Download audio';
    if (f.type === 'image') return 'Download image';
    if (f.height) return 'Download ' + f.height + 'p';
    return 'Download ' + String(f.label || 'best quality').toLowerCase();
  }
  // Refresh the selection summary and the Download button label
  // from the currently selected format.
  function updateSelection() {
    var f = selectedFormat;
    if (!f) { selectionSummary.hidden = true; return; }
    var parts = formatParts(f);
    selectionSummary.textContent = '';
    var strong = document.createElement('strong');
    strong.textContent = parts.label;
    selectionSummary.appendChild(document.createTextNode('Selected: '));
    selectionSummary.appendChild(strong);
    selectionSummary.appendChild(document.createTextNode(
      ' · ' + parts.sub + ' · ' + parts.size));
    selectionSummary.hidden = false;
    getBtn.textContent = downloadLabel(f);
  }
  function selectFormat(f, btn) {
    selectedFormat = f;
    formatList.querySelectorAll('.format-btn').forEach(function (x) {
      x.classList.remove('selected');
      x.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('selected');
    btn.setAttribute('aria-pressed', 'true');
    updateSelection();
  }

  // ——— Download progress (honest: only real numbers) ———
  // The job reports a real progress percentage while working.
  // When it is a number above zero we show a determinate bar;
  // otherwise an indeterminate shimmer — never a fake percentage.
  function showProgress(pct) {
    progressEl.hidden = false;
    if (typeof pct === 'number' && pct > 0) {
      progressEl.classList.remove('indeterminate');
      progressFill.style.width = Math.min(100, Math.max(0, pct)) + '%';
    } else {
      progressEl.classList.add('indeterminate');
      progressFill.style.width = '';
    }
  }
  function hideProgress() {
    progressEl.hidden = true;
    progressEl.classList.remove('indeterminate');
    progressFill.style.width = '';
  }

  // ——— Delivered-quality summary ———
  // Shown when a download completes, from the job's
  // downloadedFormat (the format actually delivered, which can
  // differ from the requested one). The qualityNote is shown
  // alongside it when the provider substituted a quality.
  //
  // Two display rules, both honest:
  //  - When the delivered id matches the requested id, the
  //    delivered quality IS the requested one, so the selected
  //    format's human label is shown. (The API's native record
  //    carries the raw yt-dlp format id as its label, e.g.
  //    "1236668944517301v", which is meaningless to display.)
  //  - The size is the ACTUAL delivered byte count
  //    (downloadedFormat.filesize) formatted for display, when
  //    the API reports one; otherwise the extract's size label,
  //    otherwise "Size unavailable". Sizes are never invented.
  function humanSize(n) {
    if (!n || n <= 0) return null;
    var units = ['B', 'KB', 'MB', 'GB'];
    var i = 0, v = n;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }
  function showDone(j) {
    var delivered = j.downloadedFormat;
    var requestedId = j.requestedFormatId
      || (selectedFormat && selectedFormat.id);
    var f = null;
    if (delivered && delivered.id && requestedId
        && delivered.id === requestedId) {
      f = selectedFormat; // exact match — use the human label
    } else if (delivered) {
      f = delivered; // substitution — show what actually arrived
    } else {
      f = selectedFormat;
    }
    if (!f) { doneSummary.hidden = true; return; }
    var dp = formatParts(f);
    var size = dp.size;
    if (delivered && typeof delivered.filesize === 'number'
        && delivered.filesize > 0) {
      size = humanSize(delivered.filesize) || dp.size;
    }
    doneSummary.textContent = '';
    var strong = document.createElement('strong');
    strong.textContent = 'Downloaded: ' + dp.label;
    doneSummary.appendChild(strong);
    doneSummary.appendChild(document.createTextNode(
      ' · ' + dp.sub + ' · ' + size));
    if (j.qualityNote) {
      var note = document.createElement('span');
      note.className = 'done-note';
      note.textContent = j.qualityNote;
      doneSummary.appendChild(note);
    }
    doneSummary.hidden = false;
  }

  // ——— Compact platform row (one muted line, status from the server) ———
  fetch(apiUrl('/api/platforms')).then(function (r) { return r.json(); }).then(function (d) {
    var list = (d.platforms || []).filter(function (p) { return p.status !== 'unavailable'; });
    list.forEach(function (p, i) {
      var s = document.createElement('span');
      s.className = 'platform-item' + (p.status === 'limited' ? ' limited' : '');
      s.title = p.status === 'verified' ? 'Available' : 'Limited — some links may fail';
      s.textContent = p.label;
      platformRow.appendChild(s);
      if (i < list.length - 1) {
        var sep = document.createElement('span');
        sep.className = 'platform-sep';
        sep.textContent = '·';
        platformRow.appendChild(sep);
      }
    });
  }).catch(function () { /* row stays empty; the form still works */ });

  // ——— Input: chip + paste ———
  input.addEventListener('input', function () {
    if (errorBox.classList.contains('show')) showError('');
    var name = detectClient(input.value.trim());
    if (name) { chip.textContent = name; chip.hidden = false; }
    else { chip.hidden = true; }
  });
  pasteBtn.addEventListener('click', async function () {
    try {
      var text = await navigator.clipboard.readText();
      if (text) {
        input.value = text.trim();
        input.dispatchEvent(new Event('input'));
        input.focus();
      }
    } catch (e) {
      input.focus();
      showError('Clipboard access was blocked — paste the link yourself (Ctrl+V / long-press).');
    }
  });

  // ——— Extract ———
  async function doExtract() {
    var url = input.value.trim();
    if (!url) { showError('Paste a media link first.'); input.focus(); return; }
    if (mixedContentBlocked()) { showError(mixedContentMessage()); return; }
    lastAction = 'extract';
    showError('');
    resultArea.hidden = false;
    show(loadingEl);
    setStatus('');
    doneSummary.hidden = true;
    hideProgress();
    dlBtn.disabled = true;
    dlBtn.classList.add('loading');
    dlBtn.querySelector('.btn-label').textContent = 'Reading…';
    current = null;

    try {
      var res = await fetch(apiUrl('/api/extract'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url }),
      });
      var d = await res.json().catch(function () { return null; });
      if (!d) throw new Error('Something went wrong. Please try again.');
      if (!res.ok) {
        fail((d.error && d.error.message) || 'Couldn’t read this link. Please try again.');
        return;
      }
      current = d;
      selectedItem = 0;
      renderResult();
      show(cardEl);
      setStatus('Media found — pick a quality, then download.', true);
    } catch (err) {
      fail(err.message || 'Something went wrong. Please try again.');
    } finally {
      dlBtn.disabled = false;
      dlBtn.classList.remove('loading');
      dlBtn.querySelector('.btn-label').textContent = 'Get media';
    }
  }
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    doExtract();
  });

  // ——— Retry ———
  // Re-runs the step that failed: the download when a job failed,
  // otherwise a fresh extract. The error box stays hidden while
  // the retry runs.
  retryBtn.addEventListener('click', function () {
    errorEl.hidden = true;
    if (lastAction === 'download' && current) {
      getBtn.click();
    } else {
      doExtract();
    }
  });

  function renderResult() {
    var item = current.items[selectedItem];
    platformEl.textContent = current.platformLabel;
    titleEl.textContent = current.title || item.title;
    var meta = [];
    if (item.duration) meta.push(fmtDuration(item.duration));
    meta.push(item.mediaType === 'image' ? 'Image' : item.mediaType === 'video' ? 'Video' : 'Mixed media');
    if (current.uploader) meta.push(current.uploader);
    metaEl.textContent = meta.join(' · ');

    // Media preview: image, or video via the server stream.
    mediaBox.innerHTML = '';
    var thumb = item.thumbnail || current.thumbnail;
    if (item.mediaType === 'image' && thumb) {
      var img = document.createElement('img');
      img.src = thumb;
      img.alt = titleEl.textContent;
      mediaBox.appendChild(img);
    } else if (item.mediaType === 'video' && thumb) {
      var img2 = document.createElement('img');
      img2.src = thumb;
      img2.alt = titleEl.textContent;
      mediaBox.appendChild(img2);
    } else if (thumb) {
      var img3 = document.createElement('img');
      img3.src = thumb;
      img3.alt = titleEl.textContent;
      mediaBox.appendChild(img3);
    }

    // Multi-item (carousel) tabs.
    var oldTabs = document.querySelector('.item-tabs');
    if (oldTabs) oldTabs.remove();
    if (current.items.length > 1) {
      var tabs = document.createElement('div');
      tabs.className = 'item-tabs';
      current.items.forEach(function (it, i) {
        var t = document.createElement('button');
        t.type = 'button';
        t.className = 'item-tab' + (i === selectedItem ? ' selected' : '');
        t.textContent = (it.mediaType === 'image' ? 'Image ' : 'Clip ') + (i + 1);
        t.addEventListener('click', function () { selectedItem = i; renderResult(); });
        tabs.appendChild(t);
      });
      cardEl.insertBefore(tabs, mediaBox.nextSibling);
    }

    // Quality / format options — one full-width row each, with a
    // radio, the resolution, the container + type, and the file
    // size (or "Size unavailable" when the API gives none).
    formatList.innerHTML = '';
    selectedFormat = null;
    item.formats.forEach(function (f, i) {
      var parts = formatParts(f);
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'format-btn' + (i === 0 ? ' selected' : '');
      b.setAttribute('aria-pressed', i === 0 ? 'true' : 'false');
      var radio = document.createElement('span');
      radio.className = 'fmt-radio';
      radio.setAttribute('aria-hidden', 'true');
      var main = document.createElement('span');
      main.className = 'fmt-main';
      var lab = document.createElement('span');
      lab.className = 'fmt-label';
      lab.textContent = parts.label;
      var sub = document.createElement('span');
      sub.className = 'fmt-sub';
      sub.textContent = parts.sub;
      main.appendChild(lab);
      main.appendChild(sub);
      var sz = document.createElement('span');
      sz.className = 'fmt-size';
      sz.textContent = parts.size;
      b.appendChild(radio);
      b.appendChild(main);
      b.appendChild(sz);
      b.addEventListener('click', function () { selectFormat(f, b); });
      if (i === 0) selectedFormat = f;
      formatList.appendChild(b);
    });
    doneSummary.hidden = true;
    hideProgress();
    updateSelection();
  }

  // ——— Download ———
  // Creates a background job, polls its status once a second, and
  // navigates to the finished file. The server deletes the temp
  // file after serving it. If the backend predates the jobs API
  // (404), fall back to the synchronous /api/download endpoint.
  var pollTimer = null;
  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  // The API rejects titles over 120 characters (it becomes the
  // download filename). Some platforms return very long titles
  // (TikTok captions with hashtags), so truncate — the displayed
  // title is unaffected, only the filename sent to the API.
  function jobTitle() {
    var t = (current.items[selectedItem].title || current.title || '');
    return t.length > 120 ? t.slice(0, 120) : t;
  }
  function legacyDownload() {
    var item = current.items[selectedItem];
    var f = selectedFormat || item.formats[0];
    var qs = new URLSearchParams({
      url: input.value.trim(),
      formatId: f.id,
      title: jobTitle(),
    });
    hideProgress();
    setStatus('Download started.', true);
    window.location.href = apiUrl('/api/download?' + qs.toString());
  }
  getBtn.addEventListener('click', async function () {
    if (!current) return;
    if (mixedContentBlocked()) { fail(mixedContentMessage()); return; }
    var item = current.items[selectedItem];
    var f = selectedFormat || item.formats[0];
    if (!f) return;
    lastAction = 'download';
    getBtn.disabled = true;
    doneSummary.hidden = true;
    showProgress(0);
    setStatus('Preparing your download…', true);
    var jobId;
    try {
      var res = await fetch(apiUrl('/api/jobs'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: input.value.trim(),
          formatId: f.id,
          title: jobTitle(),
        }),
      });
      if (res.status === 404) { legacyDownload(); return; }
      var d = await res.json().catch(function () { return null; });
      if (res.status === 429) {
        hideProgress();
        setStatus('The server is busy right now — please wait a moment and try again.');
        getBtn.disabled = false;
        return;
      }
      if (!res.ok || !d || !d.jobId) {
        hideProgress();
        fail((d && d.error && d.error.message) || 'Couldn’t start the download. Please try again.');
        getBtn.disabled = false;
        return;
      }
      jobId = d.jobId;
    } catch (err) {
      hideProgress();
      fail('Couldn’t reach the server. Check your connection and try again.');
      getBtn.disabled = false;
      return;
    }
    var polls = 0;
    stopPolling();
    pollTimer = setInterval(async function () {
      polls++;
      if (polls > 600) { // 10 minutes of polling
        stopPolling();
        hideProgress();
        setStatus('This is taking longer than expected — the download may still finish. Try again in a moment.');
        getBtn.disabled = false;
        return;
      }
      try {
        var r = await fetch(apiUrl('/api/jobs/' + encodeURIComponent(jobId)));
        var j = await r.json().catch(function () { return null; });
        if (!r.ok || !j) {
          stopPolling();
          hideProgress();
          fail('Lost track of the download. Please try again.');
          getBtn.disabled = false;
          return;
        }
        if (j.status === 'working') {
          var stage = j.stage === 'extracting' ? 'Reading the media…' : 'Downloading…';
          var pct = (typeof j.progress === 'number' && j.progress > 0)
            ? j.progress : 0;
          showProgress(pct);
          setStatus(stage + (pct > 0 ? ' ' + pct + '%' : ''), true);
        } else if (j.status === 'done' && j.downloadUrl) {
          stopPolling();
          hideProgress();
          // Show what was actually delivered (resolution,
          // container, size) and any substitution note, then
          // start the file download.
          showDone(j);
          setStatus('Your download has started.', true);
          window.location.href = apiUrl(j.downloadUrl);
          getBtn.disabled = false;
        } else if (j.status === 'error') {
          stopPolling();
          hideProgress();
          fail(j.error || 'The download failed. Please try again.');
          getBtn.disabled = false;
        }
      } catch (err) {
        // Transient network blip — keep polling.
      }
    }, 1000);
  });
})();
