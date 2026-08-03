'use strict';

const els = {
  conn: document.getElementById('conn'),
  connText: document.getElementById('connText'),
  model: document.getElementById('model'),
  prompt: document.getElementById('prompt'),
  size: document.getElementById('size'),
  n: document.getElementById('n'),
  generate: document.getElementById('generate'),
  error: document.getElementById('error'),
  grid: document.getElementById('grid'),
  empty: document.getElementById('empty'),
  resultCount: document.getElementById('resultCount'),
  modeSwitch: document.getElementById('modeSwitch'),
  modeButtons: [...document.querySelectorAll('.mode-switch [data-mode]')],
  providerSwitch: document.getElementById('providerSwitch'),
  providerButtons: [...document.querySelectorAll('.provider-switch [data-provider]')],
  refs: document.getElementById('refs'),
  refsList: document.getElementById('refsList'),
  refInput: document.getElementById('refInput'),
  dropzone: document.getElementById('dropzone'),
};

let models = [];
let count = 0;
let mode = 'generate'; // 'generate' | 'edit'
let provider = 'cli'; // 'cli' | 'melious' | 'sogni'
let refFiles = []; // [{ file, url }]

function setConn(state, text) {
  els.conn.className = 'conn ' + state;
  els.connText.textContent = text;
}

async function loadModels() {
  setConn('', 'connecting…');
  els.model.innerHTML = '<option value="">loading…</option>';
  try {
    const endpoint = provider === 'sogni' ? '/api/sogni/models' : (provider === 'melious' ? '/api/melious/models' : '/api/models');
    const res = await fetch(endpoint);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || data?.error || `Failed (${res.status})`);
    models = data.models || [];
    if (!models.length) throw new Error('No models returned');
    els.model.innerHTML = '';
    const ids = models.map((m) => (typeof m === 'string' ? m : m.id));
    for (const id of ids) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = id;
      els.model.appendChild(opt);
    }
    if (provider === 'melious' && ids.includes('flux-2-dev')) els.model.value = 'flux-2-dev';
    else if (ids.includes('gemini-3.1-flash-image')) els.model.value = 'gemini-3.1-flash-image';
    else if (ids.includes('gpt-image-2')) els.model.value = 'gpt-image-2';
    else if (ids.includes('gpt-image-1.5')) els.model.value = 'gpt-image-1.5';
    else if (ids.length) els.model.value = ids[0];
    setConn('ok', 'connected');
  } catch (err) {
    console.error(err);
    setConn('err', 'offline');
    els.model.innerHTML = '<option value="">no models</option>';
  }
}

function showError(msg) {
  els.error.textContent = msg;
  els.error.hidden = false;
}

function hideError() {
  els.error.hidden = true;
}

/* ---------- mode ---------- */
function setMode(m) {
  mode = m;
  els.modeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  els.refs.hidden = m !== 'edit';
  setButtonLabel();
}

function setProvider(p) {
  provider = p;
  els.providerButtons.forEach((b) => b.classList.toggle('active', b.dataset.provider === p));
  setButtonLabel();
  loadModels();
}

function setButtonLabel() {
  if (mode === 'edit') els.generate.querySelector('.btn-label').textContent = 'Apply edit';
  else els.generate.querySelector('.btn-label').textContent = provider === 'sogni' ? 'Generate' : 'Generate';
}

/* ---------- reference images ---------- */
function addRefs(files) {
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    refFiles.push({ file, url: URL.createObjectURL(file) });
  }
  renderRefs();
}

function removeRef(i) {
  URL.revokeObjectURL(refFiles[i].url);
  refFiles.splice(i, 1);
  renderRefs();
}

function renderRefs() {
  els.refsList.innerHTML = '';
  refFiles.forEach((r, i) => {
    const thumb = document.createElement('div');
    thumb.className = 'ref-thumb';
    const img = document.createElement('img');
    img.src = r.url;
    img.alt = `ref ${i + 1}`;
    const idx = document.createElement('span');
    idx.className = 'ref-idx';
    idx.textContent = i + 1;
    const rm = document.createElement('button');
    rm.className = 'ref-rm';
    rm.textContent = '×';
    rm.title = 'Remove';
    rm.addEventListener('click', () => removeRef(i));
    thumb.append(img, idx, rm);
    els.refsList.appendChild(thumb);
  });
}

els.modeSwitch.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-mode]');
  if (btn) setMode(btn.dataset.mode);
});
els.providerSwitch.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-provider]');
  if (btn) setProvider(btn.dataset.provider);
});
els.refInput.addEventListener('change', () => {
  addRefs([...els.refInput.files]);
  els.refInput.value = '';
});
els.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropzone.classList.add('drag');
});
els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('drag'));
els.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropzone.classList.remove('drag');
  addRefs([...e.dataTransfer.files]);
});

/* ---------- results ---------- */
function addCard(imgUrl, model) {
  els.empty.hidden = true;
  const card = document.createElement('div');
  card.className = 'card';

  const img = document.createElement('img');
  img.src = imgUrl;
  img.alt = 'result image';

  const badge = document.createElement('div');
  badge.className = 'badge';
  badge.textContent = model;

  const actions = document.createElement('div');
  actions.className = 'actions';

  const dl = document.createElement('button');
  dl.textContent = 'Download';
  dl.addEventListener('click', () => {
    // For remote URLs, fetch -> blob so cross-origin downloads keep working.
    if (imgUrl.startsWith('http')) {
      fetch(imgUrl)
        .then((r) => r.blob())
        .then((blob) => {
          const u = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = u;
          a.download = `imagen-${model}-${Date.now()}.png`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(u), 2000);
        })
        .catch(() => {
          const a = document.createElement('a');
          a.href = imgUrl;
          a.target = '_blank';
          a.click();
        });
    } else {
      const a = document.createElement('a');
      a.href = imgUrl;
      a.download = `imagen-${model}-${Date.now()}.png`;
      a.click();
    }
  });
  actions.appendChild(dl);

  card.append(img, badge, actions);
  els.grid.appendChild(card);
}

function addCards(items, model) {
  let added = 0;
  for (const it of items) {
    let url;
    if (it.b64_json) {
      const prefix = it.b64_json.match(/^data:image\/(png|jpeg);base64,/) ? '' : 'data:image/png;base64,';
      url = prefix + it.b64_json;
    } else if (it.url) {
      url = it.url;
    } else {
      continue;
    }
    count++;
    added++;
    addCard(url, model);
  }
  if (added) {
    els.resultCount.textContent = count + (count === 1 ? ' image' : ' images');
  }
  return added;
}

/* ---------- file -> base64 ---------- */
function fileToDataUri(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/* ---------- actions ---------- */
function setBusy(busy, label) {
  els.generate.disabled = busy;
  els.generate.querySelector('.spinner').hidden = !busy;
  els.generate.querySelector('.btn-label').textContent = busy ? label : (mode === 'edit' ? 'Apply edit' : 'Generate');
  setConn(busy ? '' : 'ok', busy ? 'working…' : 'connected');
}

async function generate() {
  const prompt = els.prompt.value.trim();
  if (!prompt) {
    showError('Please enter a prompt.');
    els.prompt.focus();
    return;
  }
  hideError();

  const model = els.model.value;
  const size = els.size.value;
  const n = parseInt(els.n.value, 10);

  if (provider === 'sogni') return generateSogni(model, size, n, prompt);
  if (provider === 'melious') return generateMelious(model, size, n, prompt);
  return generateCli(model, size, n, prompt);
}

async function generateCli(model, size, n, prompt) {
  if (mode === 'edit' && !refFiles.length) {
    showError('Add at least one reference image.');
    return;
  }
  setBusy(true, 'Generating…');
  try {
    let res, data;
    if (mode === 'edit') {
      const fd = new FormData();
      fd.append('model', model);
      fd.append('prompt', prompt);
      fd.append('size', size);
      fd.append('n', String(n));
      for (const r of refFiles) fd.append('image', r.file);
      res = await fetch('/api/edit', { method: 'POST', body: fd });
    } else {
      res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt, size, n }),
      });
    }
    data = await res.json();
    if (!res.ok) {
      const msg = data?.error?.message || data?.error || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    if (!addCards(Array.isArray(data?.data) ? data.data : [], model)) {
      throw new Error('No images returned');
    }
  } catch (err) {
    console.error(err);
    showError(err.message);
  } finally {
    setBusy(false);
  }
}

async function generateSogni(model, size, n, prompt) {
  if (mode === 'edit' && !refFiles.length) {
    showError('Add at least one reference image.');
    return;
  }
  setBusy(true, 'Generating…');
  try {
    const body = { model, prompt, n, size };
    if (mode === 'edit') {
      const contextImages = [];
      for (const r of refFiles) {
        contextImages.push(await fileToDataUri(r.file));
      }
      body.contextImages = contextImages;
    }
    const res = await fetch('/api/sogni/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      const msg = data?.error?.message || data?.error || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    if (!addCards(Array.isArray(data?.data) ? data.data : [], model)) {
      throw new Error('No images returned');
    }
  } catch (err) {
    console.error(err);
    showError(err.message);
  } finally {
    setBusy(false);
  }
}

async function generateMelious(model, size, n, prompt) {
  setBusy(true, 'Generating…');
  try {
    const res = await fetch('/api/melious/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, size, n }),
    });
    const data = await res.json();
    if (!res.ok) {
      const msg = data?.error?.message || data?.error || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    if (!addCards(Array.isArray(data?.data) ? data.data : [], model)) {
      throw new Error('No images returned');
    }
  } catch (err) {
    console.error(err);
    showError(err.message);
  } finally {
    setBusy(false);
  }
}

els.generate.addEventListener('click', generate);
els.prompt.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    generate();
  }
});

setMode('generate');
setProvider('cli');
loadModels();
