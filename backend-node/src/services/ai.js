'use strict';
const axios = require('axios');
const config = require('../config');
const { HttpError } = require('../utils/http');

const client = axios.create({
  baseURL: config.ai.url,
  timeout: config.ai.timeout,
  headers: { 'X-Internal-Key': config.ai.key },
  maxBodyLength: 50 * 1024 * 1024,
  maxContentLength: 50 * 1024 * 1024,
});

function wrap(err) {
  if (err.response) {
    const detail = err.response.data && (err.response.data.detail || err.response.data.message);
    return new HttpError(err.response.status >= 500 ? 502 : err.response.status,
      `AI Service: ${typeof detail === 'string' ? detail : JSON.stringify(detail || err.message)}`);
  }
  return new HttpError(503, `AI Service tidak dapat dihubungi (${config.ai.url}): ${err.code || err.message}`);
}

async function call(method, url, data, opts = {}) {
  try {
    const res = await client.request({ method, url, data, ...opts });
    return res.data;
  } catch (err) {
    throw wrap(err);
  }
}

module.exports = {
  health: () => call('get', '/health'),
  getConfig: () => call('get', '/config'),
  setConfig: (body) => call('post', '/config', body),
  extract: (images, excludeLabel, opts = {}) => call(
    'post',
    '/extract',
    {
      images,
      exclude_label: excludeLabel ? String(excludeLabel) : null,
      mode: opts.mode || 'enrollment',
      check_duplicate: opts.checkDuplicate !== false,
    },
    { timeout: images.length > 1 ? Math.max(config.ai.timeout, 60000) : config.ai.timeout },
  ),
  train: (items, extra = {}) => call('post', '/train', { items, ...extra }, { timeout: Math.max(config.ai.timeout, 60000) }),
  recognize: (body) => call('post', '/recognize', body),
  livenessReset: (token) => call('post', '/liveness/reset', { token }),
  evaluate: (body) => call('post', '/evaluate', body, { timeout: config.ai.evalTimeout }),
  latestEvaluation: () => call('get', '/evaluate/latest'),
  datasetSummary: () => call('get', '/dataset/summary'),
  reportStream: async (fmt) => {
    try {
      return await client.get(`/evaluate/report/${encodeURIComponent(fmt)}`, { responseType: 'stream' });
    } catch (err) {
      throw wrap(err);
    }
  },
};
