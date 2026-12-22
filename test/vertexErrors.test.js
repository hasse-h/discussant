const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyVertexError, checkVertexAuthStatus } = require('../src/utils/vertexAuth');

const kind = e => classifyVertexError(e, { project: 'p1', location: 'global' });

test('Vertex auth error classification is actionable (H6)', () => {
    const expired = kind(new Error('invalid_grant: reauth related error (invalid_rapt)'));
    assert.equal(expired.kind, 'auth_expired');
    assert.equal(expired.message, "Vertex AI authentication expired — run 'gcloud auth application-default login'");

    assert.equal(kind({ status: 401, message: 'Request had invalid authentication credentials' }).kind, 'unauthenticated');
    assert.match(kind({ status: 401, message: '' }).message, /401.*gcloud auth application-default login/);

    const denied = kind({ status: 403, message: 'PERMISSION_DENIED' });
    assert.equal(denied.kind, 'permission_denied');
    assert.match(denied.message, /project "p1".*roles\/aiplatform\.user/);

    const nf = kind(new Error('got status: 404 Not Found. Publisher model gemini-x was not found'));
    assert.equal(nf.kind, 'not_found');
    assert.match(nf.message, /location "global"/);

    assert.equal(kind({ code: 429, message: 'RESOURCE_EXHAUSTED' }).kind, 'quota');
    assert.equal(kind(new Error('Live connection closed before setup completed (code 1011): UNAVAILABLE')).kind, 'server');
    assert.equal(kind(new Error('Could not load the default credentials.')).kind, 'no_credentials');
    assert.equal(kind(new Error('weird')).message, 'Vertex AI error: weird');
    for (const e of [{ status: 401 }, { status: 403 }, { status: 429 }, new Error('invalid_grant')]) {
        assert.doesNotMatch(kind(e).message, /API key/i);
    }
});

test('access-token mode warns about the ~1 h TTL; missing project fails fast', async () => {
    const r = await checkVertexAuthStatus({ vertexProject: 'p1', vertexAuthMode: 'access_token', vertexAccessToken: 'ya29.fake' });
    assert.match(r.warning, /about 1 hour/);
    const none = await checkVertexAuthStatus({ vertexProject: ' ', vertexAuthMode: 'access_token', vertexAccessToken: 'x' });
    assert.equal(none.ok, false);
});
