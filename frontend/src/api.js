export async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(`/api${path}`, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
  const contentType = response.headers.get('content-type') || '';
  const body = contentType.includes('application/json')
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    throw new Error(body?.error || 'The request could not be completed');
  }
  return body;
}

export function upload(path, body, { method = 'POST', onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, `/api${path}`);
    request.withCredentials = true;
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener('load', () => {
      const contentType = request.getResponseHeader('content-type') || '';
      let responseBody = request.responseText;
      if (contentType.includes('application/json')) {
        try {
          responseBody = JSON.parse(request.responseText);
        } catch {
          responseBody = {};
        }
      }
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(responseBody?.error || 'The upload could not be completed'));
        return;
      }
      resolve(responseBody);
    });
    request.addEventListener('error', () => reject(new Error('The upload could not be completed')));
    request.addEventListener('abort', () => reject(new Error('The upload was cancelled')));
    request.send(body);
  });
}

export const json = (value) => JSON.stringify(value);
