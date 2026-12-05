const status = document.getElementById('update-status');
const retry = document.getElementById('retry-update');

function waitForWorker(worker) {
  if (!worker || worker.state === 'activated') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('timeout')), 25000);
    function finish(error) {
      clearTimeout(timeout);
      worker.removeEventListener('statechange', onState);
      if (error) reject(error);
      else resolve();
    }
    function onState() {
      if (worker.state === 'activated') finish();
      else if (worker.state === 'redundant') finish(new Error('redundant'));
    }
    worker.addEventListener('statechange', onState);
    onState();
  });
}

async function update() {
  retry.hidden = true;
  status.textContent = 'Проверяем обновления…';
  let registration;
  try {
    registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    await registration.update();
    const worker = registration.installing ?? registration.waiting ?? registration.active;
    if (!worker) throw new Error('registration');
    const activate = () => {
      if (worker.state === 'installed') worker.postMessage('bookworm-activate');
    };
    worker.addEventListener('statechange', activate);
    try {
      activate();
      await waitForWorker(worker);
    } finally {
      worker.removeEventListener('statechange', activate);
    }
    location.replace('./');
  } catch {
    status.textContent = 'Обновление не загрузилось. Проверьте подключение и повторите.';
    retry.hidden = false;
  }
}
retry.onclick = () => void update();
void update();
