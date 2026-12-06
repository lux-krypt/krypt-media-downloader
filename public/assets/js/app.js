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
  var statusEl = document.getElementById('status');
  var getBtn = document.getElementById('get-btn');
  var platformRow = document.getElementById('platform-row');

  var current = null;      // last /api/extract response
  var selectedItem = 0;    // index into current.items
  var selectedFormat = null;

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
  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var url = input.value.trim();
    if (!url) { showError('Paste a media link first.'); input.focus(); return; }
    if (mixedContentBlocked()) { showError(mixedContentMessage()); return; }
    showError('');
    resultArea.hidden = false;
    show(loadingEl);
    setStatus('');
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
      dlBtn.querySelector('.btn-label').textContent = 'Download';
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

    // Quality / format options.
    formatList.innerHTML = '';
    selectedFormat = null;
    item.formats.forEach(function (f, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'format-btn' + (i === 0 ? ' selected' : '');
      b.innerHTML = f.label + (f.filesizeLabel ? ' <small>' + f.filesizeLabel + '</small>' : '');
      b.addEventListener('click', function () {
        selectedFormat = f;
        formatList.querySelectorAll('.format-btn').forEach(function (x) { x.classList.remove('selected'); });
        b.classList.add('selected');
      });
      if (i === 0) selectedFormat = f;
      formatList.appendChild(b);
    });
    getBtn.textContent = item.mediaType === 'image' ? 'Download Image' : 'Download';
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
    setStatus('Download started.', true);
    window.location.href = apiUrl('/api/download?' + qs.toString());
  }
  getBtn.addEventListener('click', async function () {
    if (!current) return;
    if (mixedContentBlocked()) { fail(mixedContentMessage()); return; }
    var item = current.items[selectedItem];
    var f = selectedFormat || item.formats[0];
    if (!f) return;
    getBtn.disabled = true;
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
        setStatus('The server is busy right now — please wait a moment and try again.');
        return;
      }
      if (!res.ok || !d || !d.jobId) {
        fail((d && d.error && d.error.message) || 'Couldn’t start the download. Please try again.');
        return;
      }
      jobId = d.jobId;
    } catch (err) {
      fail('Couldn’t reach the server. Check your connection and try again.');
      return;
    }
    var polls = 0;
    stopPolling();
    pollTimer = setInterval(async function () {
      polls++;
      if (polls > 600) { // 10 minutes of polling
        stopPolling();
        setStatus('This is taking longer than expected — the download may still finish. Try again in a moment.');
        getBtn.disabled = false;
        return;
      }
      try {
        var r = await fetch(apiUrl('/api/jobs/' + encodeURIComponent(jobId)));
        var j = await r.json().catch(function () { return null; });
        if (!r.ok || !j) {
          stopPolling();
          fail('Lost track of the download. Please try again.');
          getBtn.disabled = false;
          return;
        }
        if (j.status === 'working') {
          var stage = j.stage === 'extracting' ? 'Reading the media…' : 'Downloading…';
          var pct = (typeof j.progress === 'number' && j.progress > 0)
            ? ' ' + j.progress + '%' : '';
          setStatus(stage + pct, true);
        } else if (j.status === 'done' && j.downloadUrl) {
          stopPolling();
          // The API reports qualityNote when the downloaded
          // quality differs from the requested one — show the
          // actual quality delivered instead of a generic line.
          setStatus(j.qualityNote || 'Download ready.', true);
          window.location.href = apiUrl(j.downloadUrl);
          getBtn.disabled = false;
        } else if (j.status === 'error') {
          stopPolling();
          fail(j.error || 'The download failed. Please try again.');
          getBtn.disabled = false;
        }
      } catch (err) {
        // Transient network blip — keep polling.
      }
    }, 1000);
  });
})();
