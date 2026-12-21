(() => {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const STORAGE_KEY = 'remet_cockpit_v2';
  const BRANCH_RE = /^(feat|fix|hotfix|refactor|hw|driver|docs|test|chore)\/[a-z0-9][a-z0-9._-]*$/;

  const state = Object.assign({
    repo: 'XAI-Medica/Remet',
    ref: 'master',
    runnerRepo: 'XAI-Medica/remet-ci-runner',
    runnerRef: 'main',
    patchBranch: 'fix/cp-work',
    patchBaseBranch: 'master',
    token: '',
    live: false,
    lastRunText: ''
  }, JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'));

  const $ = (id) => document.getElementById(id);
  let pollTimer = null;

  function toast(msg, type = '') {
    const box = $('toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function syncHeader() {
    $('activeBranchBadge').textContent = 'branch: ' + (state.ref || 'master');
    $('runnerBadge').textContent = 'runner: ' + (state.runnerRepo || 'remet-ci-runner');
    $('liveToggle').checked = !!state.live;
    const modeBadge = $('modeBadge');
    if (state.live && state.token) {
      modeBadge.textContent = 'Live GitHub API';
      modeBadge.className = 'badge ok';
    } else if (state.live) {
      modeBadge.textContent = 'Live (потрібен PAT)';
      modeBadge.className = 'badge err';
    } else {
      modeBadge.textContent = 'Demo / Dry-run';
      modeBadge.className = 'badge warn';
    }
  }

  function saveState() {
    state.repo = $('ghRepo').value.trim() || 'XAI-Medica/Remet';
    state.ref = $('ghRef').value.trim() || 'master';
    state.runnerRepo = $('ghRunnerRepo').value.trim() || 'XAI-Medica/remet-ci-runner';
    state.runnerRef = $('ghRunnerRef').value.trim() || 'main';
    state.patchBranch = $('patchBranch').value.trim() || 'fix/cp-work';
    state.patchBaseBranch = $('patchBaseBranch').value.trim() || state.ref;
    state.token = $('ghToken').value.trim();
    state.live = $('liveToggle').checked;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    syncHeader();
  }

  function switchTab(tab) {
    document.querySelectorAll('.tab-section').forEach((s) => s.classList.add('hidden'));
    const target = $('tab-' + tab);
    if (target) target.classList.remove('hidden');
    document.querySelectorAll('[data-tab]').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-tab') === tab);
    });
  }

  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => switchTab(el.getAttribute('data-tab')));
  });

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function checkPatchEncoding() {
    const txt = $('patchContent').value;
    const badge = $('patchEncBadge');
    if (!txt.trim()) {
      badge.textContent = 'Очікує патч';
      badge.className = 'badge';
      return true;
    }
    const issues = [];
    if (txt.includes('\ufffd')) issues.push('U+FFFD');
    if (txt.startsWith('\ufeff')) issues.push('BOM');
    if (/[\u201c\u201d\u2018\u2019\u00a0]/.test(txt)) issues.push('smart-quotes/NBSP');
    if (issues.length) {
      badge.textContent = 'Ризик кодування: ' + issues.join(', ');
      badge.className = 'badge warn';
      return false;
    }
    badge.textContent = `UTF-8 OK (${txt.length} chars)`;
    badge.className = 'badge ok';
    return true;
  }

  function buildGhDispatchCmd(workflow, inputs) {
    const flags = Object.entries(inputs).map(([k, v]) => `-f ${k}="${v}"`).join(' ');
    return `gh workflow run ${workflow} --repo ${state.runnerRepo} --ref ${state.runnerRef} ${flags}`;
  }

  async function dispatchPublicRunner(workflow, inputs, outEl, stepEl) {
    saveState();
    const cli = buildGhDispatchCmd(workflow, inputs);
    if (!state.live) {
      outEl.textContent = `[DRY-RUN -> Public Runner]\n${cli}`;
      if (stepEl) stepEl.classList.add('done');
      return true;
    }
    if (!state.token) {
      outEl.textContent = 'Помилка: вкажіть GitHub PAT на вкладці "GitHub & History".';
      toast('Вкажіть GitHub PAT у налаштуваннях', 'err');
      return false;
    }
    outEl.textContent = `Відправка ${workflow} на ${state.runnerRepo}@${state.runnerRef}...`;
    try {
      const res = await fetch(`https://api.github.com/repos/${state.runnerRepo}/actions/workflows/${workflow}/dispatches`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${state.token}`,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ ref: state.runnerRef, inputs })
      });
      if (res.status === 204) {
        outEl.textContent = `Запущено ${workflow} на Public Runner (${state.runnerRepo}). Автооновлення статусу ввімкнено...`;
        if (stepEl) stepEl.classList.add('done');
        toast(`Запущено ${workflow}`, 'ok');
        setTimeout(() => refreshRuns(true), 2500);
        return true;
      }
      outEl.textContent = `GitHub API ${res.status}: ${await res.text()}`;
      toast(`Помилка API ${res.status}`, 'err');
      return false;
    } catch (err) {
      outEl.textContent = `Помилка мережі: ${err.message}`;
      toast(err.message, 'err');
      return false;
    }
  }

  async function stagePatchInThrowawayBranch(targetBranch, baseBranch, stagingBranch, filePath, contentText, outEl) {
    const headers = {
      'Authorization': `Bearer ${state.token}`,
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/json'
    };
    const apiBase = `https://api.github.com/repos/${state.repo}`;

    let baseSha = null;
    const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`, { headers });
    if (refRes.ok) {
      baseSha = (await refRes.json()).object.sha;
    } else {
      const fallbackRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(baseBranch)}`, { headers });
      if (!fallbackRes.ok) throw new Error(`Не знайдено базову гілку ${baseBranch}: HTTP ${fallbackRes.status}`);
      baseSha = (await fallbackRes.json()).object.sha;
    }

    const stageRefRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(stagingBranch)}`, { headers });
    if (stageRefRes.status === 404) {
      outEl.textContent = `Створення тимчасової staging-гілки ${stagingBranch}...`;
      const createRes = await fetch(`${apiBase}/git/refs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ref: `refs/heads/${stagingBranch}`, sha: baseSha })
      });
      if (!createRes.ok) throw new Error(`Не вдалося створити staging-гілку: HTTP ${createRes.status}`);
    } else if (stageRefRes.ok) {
      await fetch(`${apiBase}/git/refs/heads/${encodeURIComponent(stagingBranch)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ sha: baseSha, force: true })
      });
    } else {
      throw new Error(`Помилка перевірки staging-гілки: HTTP ${stageRefRes.status}`);
    }

    let fileSha;
    const getFileRes = await fetch(`${apiBase}/contents/${filePath}?ref=${encodeURIComponent(stagingBranch)}`, { headers });
    if (getFileRes.ok) fileSha = (await getFileRes.json()).sha;

    outEl.textContent = `Запис ${filePath} у тимчасову гілку ${stagingBranch} (робоча ${targetBranch} не змінюється)...`;
    const putBody = {
      message: `chore(ci): stage incoming patch for ${targetBranch}`,
      content: utf8ToBase64(contentText),
      branch: stagingBranch
    };
    if (fileSha) putBody.sha = fileSha;

    const putRes = await fetch(`${apiBase}/contents/${filePath}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(putBody)
    });
    if (!putRes.ok) throw new Error(`Помилка запису файлу у staging: HTTP ${putRes.status} ${await putRes.text()}`);
  }

  async function loadBranches() {
    if (!state.live || !state.token) return;
    try {
      const res = await fetch(`https://api.github.com/repos/${state.repo}/branches?per_page=40`, {
        headers: { 'Authorization': `Bearer ${state.token}`, 'Accept': 'application/vnd.github+json' }
      });
      if (!res.ok) return;
      const branches = await res.json();
      const dl = $('repoBranchesList');
      dl.innerHTML = branches.map((b) => `<option value="${b.name}">`).join('');
    } catch (_) {}
  }

  async function refreshRuns(autoPoll = false) {
    saveState();
    const ul = $('runsList');
    if (!state.live || !state.token) {
      ul.innerHTML = '<li><span>Demo-режим: увімкніть "Live GitHub API" та вкажіть PAT.</span></li>';
      return;
    }
    try {
      const res = await fetch(`https://api.github.com/repos/${state.runnerRepo}/actions/runs?per_page=8`, {
        headers: { 'Authorization': `Bearer ${state.token}`, 'Accept': 'application/vnd.github+json' }
      });
      const data = await res.json();
      const runs = data.workflow_runs || [];
      if (!runs.length) {
        ul.innerHTML = '<li><span>Запусків на Public Runner не знайдено.</span></li>';
        return;
      }
      state.lastRunText = `${runs[0].name}: ${runs[0].conclusion || runs[0].status} — ${runs[0].html_url}`;
      const hasActive = runs.some((r) => r.status === 'in_progress' || r.status === 'queued');
      $('livePollBadge').classList.toggle('hidden', !hasActive);

      ul.innerHTML = runs.map((r) => {
        const cls = r.conclusion === 'success' ? 'ok' : (r.conclusion === 'failure' ? 'err' : 'warn');
        const status = r.conclusion || r.status;
        return `<li><span><strong>${r.name}</strong> <span class="hint">#${r.run_number}</span></span><span><span class="badge ${cls}">${status}</span> <a href="${r.html_url}" target="_blank" rel="noopener">Логи</a></span></li>`;
      }).join('');

      if (pollTimer) clearTimeout(pollTimer);
      if (hasActive || autoPoll) {
        pollTimer = setTimeout(() => refreshRuns(false), 8000);
      }
    } catch (err) {
      ul.innerHTML = `<li><span>Помилка: ${err.message}</span></li>`;
    }
  }

  async function loadSharedPayload() {
    const params = new URLSearchParams(location.search);
    if (params.get('shared') !== '1' || !('caches' in window)) return;
    try {
      const cache = await caches.open('remet-share-cache-v1');
      const resp = await cache.match('/_shared_payload.json');
      if (!resp) return;
      const payload = await resp.json();
      await cache.delete('/_shared_payload.json');
      switchTab('gate');
      $('patchContent').value = payload.fileContent || payload.text || payload.url || '';
      if (payload.fileName && (payload.fileName.endsWith('.diff') || payload.fileName.endsWith('.patch'))) {
        $('patchType').value = 'diff';
      }
      checkPatchEncoding();
      $('patchOutput').textContent = payload.encodingWarning || `Отримано через Share: ${payload.fileName || 'текст'}`;
      toast('Патч завантажено через Share', 'ok');
    } catch (_) {}
  }

  // Init form values
  $('ghRepo').value = state.repo;
  $('ghRef').value = state.ref;
  $('ghRunnerRepo').value = state.runnerRepo;
  $('ghRunnerRef').value = state.runnerRef;
  $('ghToken').value = state.token;
  $('patchBranch').value = state.patchBranch || 'fix/cp-work';
  $('patchBaseBranch').value = state.patchBaseBranch || state.ref || 'master';
  $('prBranch').value = state.patchBranch || 'fix/cp-work';
  syncHeader();
  loadSharedPayload();
  if (state.live && state.token) {
    loadBranches();
    refreshRuns();
  }

  // Event listeners
  $('liveToggle').addEventListener('change', () => { saveState(); loadBranches(); refreshRuns(); });
  $('btnSaveSettings').addEventListener('click', () => { saveState(); loadBranches(); refreshRuns(); toast('Налаштування збережено', 'ok'); });
  $('patchContent').addEventListener('input', checkPatchEncoding);

  $('btnNewSafeBranch').addEventListener('click', () => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const br = `fix/cp-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    $('patchBranch').value = br;
    $('prBranch').value = br;
    saveState();
    $('patchOutput').textContent = `Згенеровано нову робочу гілку: ${br} (буде створено автоматично від ${$('patchBaseBranch').value.trim() || 'master'} лише після успішної перевірки).`;
  });

  $('btnSanitizePatch').addEventListener('click', () => {
    $('patchContent').value = $('patchContent').value
      .replace(/^\ufeff/, '')
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\u00a0/g, ' ');
    checkPatchEncoding();
    toast('Мобільні символи очищено', 'ok');
  });

  $('patchFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
    $('patchContent').value = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if (file.name.endsWith('.diff') || file.name.endsWith('.patch')) $('patchType').value = 'diff';
    else if (file.name.endsWith('.py')) $('patchType').value = 'python';
    checkPatchEncoding();
  });

  $('btnPasteClipboard').addEventListener('click', async () => {
    try {
      $('patchContent').value = await navigator.clipboard.readText();
      checkPatchEncoding();
    } catch (_) {
      $('patchOutput').textContent = 'Браузер заблокував доступ до буфера — скористайтеся «Поділитися» або вибором файлу.';
    }
  });

  $('btnApplyCloudPatch').addEventListener('click', async () => {
    saveState();
    const content = $('patchContent').value;
    const outEl = $('patchOutput');
    if (!content.trim()) { outEl.textContent = 'Спочатку передайте або оберіть файл патча.'; return; }
    if (content.includes('\ufffd')) { outEl.textContent = 'ЗАБЛОКОВАНО: у тексті є символ пошкодженого кодування U+FFFD.'; return; }

    const branch = $('patchBranch').value.trim();
    const baseBranch = $('patchBaseBranch').value.trim() || state.ref || 'master';
    if (!branch || branch === 'master' || branch === 'main') {
      outEl.textContent = 'ЗАБЛОКОВАНО: не можна застосовувати патчі напряму в master/main. Натисніть «✨ Нова».';
      return;
    }
    if (!BRANCH_RE.test(branch)) {
      outEl.textContent = `ЗАБЛОКОВАНО: назва гілки "${branch}" не відповідає формату <type>/<name>.`;
      return;
    }

    const stagingBranch = `ci/stage-${branch.replace(/[^a-zA-Z0-9._-]/g, '-')}-${Date.now().toString(36)}`;
    const ptype = $('patchType').value;
    const patchFile = ptype === 'diff' ? '.ci_incoming_patch.diff' : '.ci_incoming_patch.py';
    const cfg = $('patchBuildCfg').value;
    const inputs = {
      branch,
      base_branch: baseBranch,
      staging_branch: stagingBranch,
      patch_file: patchFile,
      patch_type: ptype,
      commit_message: $('patchCommitMsg').value.trim() || 'fix(ci): apply verified patch',
      run_build: cfg === 'none' ? 'false' : 'true',
      platform: $('patchBuildPlat').value,
      configuration: cfg === 'none' ? 'Debug_Remet' : cfg,
      auto_sync_notebook: $('patchAutoSync').value
    };

    if (!state.live) {
      outEl.textContent = `[DRY-RUN — verify-then-push]\n1) Записати ${patchFile} у тимчасову гілку ${stagingBranch} (робоча ${branch} чиста!)\n2) ${buildGhDispatchCmd('apply-patch-and-test.yml', inputs)}`;
      $('step-gate').classList.add('done');
      return;
    }
    if (!state.token) {
      outEl.textContent = 'Помилка: вкажіть GitHub PAT у вкладці "GitHub & History".';
      switchTab('settings');
      return;
    }
    try {
      await stagePatchInThrowawayBranch(branch, baseBranch, stagingBranch, patchFile, content, outEl);
      $('prBranch').value = branch;
      await dispatchPublicRunner('apply-patch-and-test.yml', inputs, outEl, $('step-gate'));
    } catch (err) {
      outEl.textContent = `Помилка: ${err.message}`;
      toast(err.message, 'err');
    }
  });

  function getPackInputs() {
    const inputs = { branch: state.ref, mode: $('packMode').value, base_ref: $('packBaseRef').value.trim() || 'master' };
    const fid = $('packGdriveFolderId').value.trim();
    if (fid) inputs.gdrive_folder_id = fid;
    return inputs;
  }

  $('btnRunPack').addEventListener('click', () => dispatchPublicRunner('pack-to-gdrive.yml', getPackInputs(), $('packOutput'), $('step-pack')));
  $('btnCopyPackCli').addEventListener('click', () => {
    const cmd = buildGhDispatchCmd('pack-to-gdrive.yml', getPackInputs());
    $('packOutput').textContent = cmd;
    navigator.clipboard?.writeText(cmd);
    toast('CLI скопійовано', 'ok');
  });

  $('btnRunBuild').addEventListener('click', () => dispatchPublicRunner('build-and-test.yml', {
    branch: state.ref,
    solution: $('buildSolution').value,
    platform: $('buildPlatform').value,
    configuration: $('buildConfig').value,
    run_cpp_tests: $('buildCppTests').value
  }, $('buildOutput'), $('step-build')));

  $('btnRunQaPkg').addEventListener('click', () => dispatchPublicRunner('build-qa-package.yml', { branch: state.ref }, $('buildOutput'), $('step-build')));
  $('btnCopyBuildCli').addEventListener('click', () => {
    const cmd = buildGhDispatchCmd('build-and-test.yml', {
      branch: state.ref,
      solution: $('buildSolution').value,
      platform: $('buildPlatform').value,
      configuration: $('buildConfig').value
    });
    $('buildOutput').textContent = cmd;
    navigator.clipboard?.writeText(cmd);
    toast('CLI скопійовано', 'ok');
  });

  $('btnCreatePrApi').addEventListener('click', async () => {
    saveState();
    const br = $('prBranch').value.trim();
    const title = $('prTitle').value.trim();
    const body = $('prBody').value.trim();
    const outEl = $('prOutput');
    if (!state.live || !state.token) {
      outEl.textContent = `gh pr create --repo ${state.repo} --base ${state.ref} --head ${br} --title "${title}"`;
      return;
    }
    try {
      const res = await fetch(`https://api.github.com/repos/${state.repo}/pulls`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${state.token}`,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ title, head: br, base: state.ref, body })
      });
      const data = await res.json();
      outEl.textContent = res.ok ? `PR створено: ${data.html_url}` : `HTTP ${res.status}: ${JSON.stringify(data)}`;
      if (res.ok) toast('PR створено', 'ok');
    } catch (err) {
      outEl.textContent = `Помилка: ${err.message}`;
    }
  });

  $('btnGenPrCmd').addEventListener('click', () => {
    $('prOutput').textContent = `gh pr create --repo ${state.repo} --base ${state.ref} --head ${$('prBranch').value.trim()} --title "${$('prTitle').value.trim()}"`;
  });

  $('btnRefreshRuns').addEventListener('click', () => refreshRuns(false));
  $('btnShareLastRun').addEventListener('click', async () => {
    const text = state.lastRunText || `Remet Public Runner: https://github.com/${state.runnerRepo}/actions`;
    if (navigator.share) {
      try { await navigator.share({ title: 'Remet CI Status', text }); } catch (_) {}
    } else {
      navigator.clipboard?.writeText(text);
      toast('Статус скопійовано в буфер', 'ok');
    }
  });
})();
