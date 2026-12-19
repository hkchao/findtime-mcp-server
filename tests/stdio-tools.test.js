'use strict';

// The stdio package's tool surface: the hosted core tools that work with an API key, and nothing that needs Google sign-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.FINDTIME_MCP_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'findtime-mcp-test-'));
process.env.FINDTIME_MCP_INSTRUMENTATION_ENABLED = 'false';

const { createFindtimeMcpServer } = require('../server.js');

const EXPECTED_TOOLS = [
  'answer_time_question',
  'get_api_diagnostics',
  'send_feedback',
  'get_findtime_help',
  'time_snapshot',
  'get_current_time',
  'get_dst_schedule',
  'convert_time',
  'get_overlap_hours',
  'find_meeting_time',
  'check_proposed_time',
  'are_they_awake',
  'rank_recurring_slot',
  'search_timezones',
  'get_location_by_id'
];

const HOSTED_ONLY_TOOLS = [
  'save_team', 'get_team', 'list_teams', 'rename_team', 'delete_team',
  'get_host_booking_profile', 'find_host_slots', 'request_booking', 'get_booking_status',
  'list_my_booking_requests', 'cancel_booking', 'reschedule_booking', 'get_my_booking_page',
  'list_booking_requests', 'approve_booking_request', 'decline_booking_request',
  'cancel_booking_as_host', 'update_booking_page', 'create_invite_link', 'revoke_invite_link'
];

function recordingFetch(calls, { status = 200, body = { ok: true, shareText: 'ok' } } = {}) {
  return async (url, init) => {
    calls.push({ url: new URL(url), init });
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      async text() { return JSON.stringify(body); }
    };
  };
}

function makeServer(calls, overrides = {}) {
  return createFindtimeMcpServer({
    apiBaseUrl: 'https://time-api.findtime.io',
    apiKey: 'test-key',
    scheduleTracking: () => {},
    fetchImpl: recordingFetch(calls),
    ...overrides
  });
}

async function listTools(server) {
  const response = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  return response.result.tools;
}

async function callTool(server, name, args) {
  const response = await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name, arguments: args }
  });
  return response.result;
}

// The calls that reach the Time API for the tool itself (not telemetry side requests).
function toolCalls(calls, toolName) {
  return calls.filter((call) => call.init.headers['X-Findtime-MCP-Tool'] === toolName);
}

test('tools/list is the hosted core set without team or booking tools', async () => {
  const previous = process.env.FINDTIME_MCP_BOOKING_TOOLS;
  process.env.FINDTIME_MCP_BOOKING_TOOLS = '1';
  try {
    const names = (await listTools(makeServer([]))).map((tool) => tool.name);
    assert.deepEqual(names, EXPECTED_TOOLS);
    for (const hostedOnly of HOSTED_ONLY_TOOLS) assert.equal(names.includes(hostedOnly), false, hostedOnly);
  } finally {
    if (previous === undefined) delete process.env.FINDTIME_MCP_BOOKING_TOOLS;
    else process.env.FINDTIME_MCP_BOOKING_TOOLS = previous;
  }
});

test('a hosted-only tool name is answered as an unknown tool', async () => {
  const calls = [];
  const result = await callTool(makeServer(calls), 'request_booking', { handle: 'someone' });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errorClass, 'unknown_tool');
  assert.equal(toolCalls(calls, 'request_booking').length, 0);
});

test('annotations: send_feedback writes, every other tool is read-only and non-destructive', async () => {
  for (const tool of await listTools(makeServer([]))) {
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
    assert.equal(tool.annotations.readOnlyHint, tool.name !== 'send_feedback', tool.name);
  }
});

test('check_proposed_time sends GET /meeting/check with the API key', async () => {
  const calls = [];
  await callTool(makeServer(calls), 'check_proposed_time', {
    locations: ['London', 'Tokyo'],
    start: '2026-11-03T09:00',
    home: 'America/Los_Angeles'
  });
  const [call] = toolCalls(calls, 'check_proposed_time');
  assert.equal(call.init.method, 'GET');
  assert.equal(call.url.pathname, '/meeting/check');
  assert.equal(call.url.searchParams.get('locations'), 'London|Tokyo');
  assert.equal(call.url.searchParams.get('start'), '2026-11-03T09:00');
  assert.equal(call.url.searchParams.get('home'), 'America/Los_Angeles');
  assert.equal(call.init.headers.Authorization, 'Bearer test-key');
});

test('are_they_awake sends GET /meeting/awake with the API key', async () => {
  const calls = [];
  await callTool(makeServer(calls), 'are_they_awake', {
    theirCities: ['Bengaluru'],
    myTime: '15:00',
    myTimezone: 'America/Los_Angeles'
  });
  const [call] = toolCalls(calls, 'are_they_awake');
  assert.equal(call.init.method, 'GET');
  assert.equal(call.url.pathname, '/meeting/awake');
  assert.equal(call.url.searchParams.get('theirCities'), 'Bengaluru');
  assert.equal(call.url.searchParams.get('myTime'), '15:00');
  assert.equal(call.url.searchParams.get('myTimezone'), 'America/Los_Angeles');
  assert.equal(call.init.headers.Authorization, 'Bearer test-key');
});

test('rank_recurring_slot sends GET /meeting/recurring with the API key', async () => {
  const calls = [];
  await callTool(makeServer(calls), 'rank_recurring_slot', {
    locations: ['San Francisco', 'London', 'Bengaluru'],
    weekday: 'Monday',
    time: '9am',
    home: 'America/Los_Angeles'
  });
  const [call] = toolCalls(calls, 'rank_recurring_slot');
  assert.equal(call.init.method, 'GET');
  assert.equal(call.url.pathname, '/meeting/recurring');
  assert.equal(call.url.searchParams.get('locations'), 'San Francisco|London|Bengaluru');
  assert.equal(call.url.searchParams.get('weekday'), 'Monday');
  assert.equal(call.url.searchParams.get('time'), '9am');
  assert.equal(call.url.searchParams.get('home'), 'America/Los_Angeles');
  assert.equal(call.init.headers.Authorization, 'Bearer test-key');
});

test('send_feedback posts the tool name to /mcp/feedback and never the query text', async () => {
  const calls = [];
  const result = await callTool(makeServer(calls), 'send_feedback', {
    tool: 'convert_time',
    query: '3pm Paris to London',
    whatWasWrong: 'wrong offset'
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.sent, true);
  const [call] = toolCalls(calls, 'send_feedback');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.url.pathname, '/mcp/feedback');
  assert.equal(call.init.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(call.init.body);
  assert.deepEqual(body, { tool: 'convert_time' });
  assert.equal(JSON.stringify(body).includes('Paris'), false);
  assert.equal(JSON.stringify(body).includes('wrong offset'), false);
});

test('send_feedback without its required fields is an error and sends nothing', async () => {
  const calls = [];
  const result = await callTool(makeServer(calls), 'send_feedback', { tool: 'convert_time' });
  assert.equal(result.isError, true);
  assert.equal(calls.length, 0);
});

const NEW_TOOL_CALLS = {
  check_proposed_time: { locations: ['London', 'Tokyo'], start: '2026-11-03T09:00', home: 'America/Los_Angeles' },
  are_they_awake: { theirCities: ['Bengaluru'], myTimezone: 'America/Los_Angeles' },
  rank_recurring_slot: { locations: ['London', 'Tokyo'], weekday: 'Monday', time: '9am', home: 'America/Los_Angeles' },
  send_feedback: { tool: 'convert_time', query: '3pm Paris to London', whatWasWrong: 'wrong offset' }
};

for (const [name, args] of Object.entries(NEW_TOOL_CALLS)) {
  test(`${name} without an API key sends no Authorization header and returns auth_failed`, async () => {
    const calls = [];
    const server = makeServer(calls, {
      apiKey: '',
      fetchImpl: recordingFetch(calls, { status: 401, body: { error: 'missing api key' } })
    });
    const result = await callTool(server, name, args);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.errorClass, 'auth_failed');
    const [call] = toolCalls(calls, name);
    assert.ok(call, 'the request still reaches the Time API, which owns key validation');
    assert.equal(call.init.headers.Authorization, undefined);
  });
}

test('meeting tools without locations fail before any request', async () => {
  const calls = [];
  const server = makeServer(calls);
  const check = await callTool(server, 'check_proposed_time', { start: '2026-11-03T09:00', home: 'Europe/London' });
  const recurring = await callTool(server, 'rank_recurring_slot', { weekday: 'Monday', time: '9am', home: 'Europe/London' });
  assert.equal(check.isError, true);
  assert.equal(recurring.isError, true);
  assert.equal(toolCalls(calls, 'check_proposed_time').length, 0);
  assert.equal(toolCalls(calls, 'rank_recurring_slot').length, 0);
});

test('a saved-group teamId without locations points to the hosted connector', async () => {
  const calls = [];
  const result = await callTool(makeServer(calls), 'find_meeting_time', { teamId: 'Marketing' });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errorClass, 'teams_not_persisted');
  assert.match(result.content[0].text, /mcp\.findtime\.io\/mcp/);
  assert.equal(toolCalls(calls, 'find_meeting_time').length, 0);
});

test('meeting tools reject the are_they_awake city aliases instead of sending no cities', async () => {
  const cases = {
    find_meeting_time: {},
    check_proposed_time: { start: '2026-11-03T09:00', home: 'Europe/London' },
    rank_recurring_slot: { weekday: 'Monday', time: '9am', home: 'Europe/London' }
  };
  for (const [name, base] of Object.entries(cases)) {
    for (const alias of [{ theirCities: ['London', 'Tokyo'] }, { theirCity: 'Tokyo' }, { teamId: 'Marketing', theirCities: ['London'] }]) {
      const calls = [];
      const result = await callTool(makeServer(calls), name, { ...base, ...alias });
      assert.equal(result.isError, true, `${name} ${JSON.stringify(alias)}`);
      assert.match(result.content[0].text, /takes locations/, name);
      assert.notEqual(result.structuredContent && result.structuredContent.errorClass, 'teams_not_persisted', name);
      assert.equal(calls.length, 0, name);
    }
  }
});

test('meeting tools still send locations when an alias is also present', async () => {
  const calls = [];
  const result = await callTool(makeServer(calls), 'find_meeting_time', { locations: ['London', 'Tokyo'], theirCity: 'Paris' });
  assert.equal(result.isError, undefined);
  const [call] = toolCalls(calls, 'find_meeting_time');
  assert.equal(call.url.searchParams.get('locations'), 'London|Tokyo');
});

test('are_they_awake still accepts theirCities and theirCity', async () => {
  for (const args of [{ theirCities: ['Bengaluru'] }, { theirCity: 'Bengaluru' }]) {
    const calls = [];
    const result = await callTool(makeServer(calls), 'are_they_awake', { ...args, myTimezone: 'America/Los_Angeles' });
    assert.equal(result.isError, undefined);
    const [call] = toolCalls(calls, 'are_they_awake');
    assert.equal(call.url.searchParams.get(Object.keys(args)[0]), 'Bengaluru');
  }
});

const FEEDBACK_ARGS = { tool: 'convert_time', query: '3pm Paris to London', whatWasWrong: 'wrong offset' };

function feedbackFetch(calls, { status = 201, headers = {}, body = { ok: true }, throws = null } = {}) {
  return async (url, init) => {
    calls.push({ url: new URL(url), init });
    if (throws) throw throws;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
      async text() { return JSON.stringify(body); }
    };
  };
}

async function sendFeedback(fetchOptions, serverOptions = {}) {
  const calls = [];
  const result = await callTool(
    makeServer(calls, { fetchImpl: feedbackFetch(calls, fetchOptions), ...serverOptions }),
    'send_feedback',
    FEEDBACK_ARGS
  );
  return { result, calls };
}

test('send_feedback on 202 says findtime.io recorded it and exactly what was sent', async () => {
  const { result, calls } = await sendFeedback({ status: 202, body: { ok: true, recorded: true, dropped: false } });
  assert.equal(result.isError, undefined);
  const sc = result.structuredContent;
  assert.equal(sc.ok, true);
  assert.equal(sc.sent, true);
  assert.equal(sc.outcome, 'recorded');
  assert.equal(sc.recorded, true);
  assert.equal(sc.status, 202);
  assert.deepEqual(sc.sentBody, { tool: 'convert_time' });
  assert.deepEqual(sc.serverResponse, { ok: true, recorded: true, dropped: false });
  assert.match(result.content[0].text, /recorded the feedback \(HTTP 202\)/);
  assert.match(result.content[0].text, /\{"tool":"convert_time"\}/);
  assert.equal(result.content[0].text.includes('Paris'), false);
  assert.equal(calls.length, 1);
});

test('send_feedback on 204 says plainly it was received but not kept, without an error', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: new URL(url), init });
    return { ok: true, status: 204, headers: { get: () => null }, async text() { return ''; } };
  };
  const result = await callTool(makeServer(calls, { fetchImpl }), 'send_feedback', FEEDBACK_ARGS);
  assert.equal(result.isError, undefined);
  const sc = result.structuredContent;
  assert.equal(sc.ok, true);
  assert.equal(sc.outcome, 'not_kept');
  assert.equal(sc.recorded, false);
  assert.equal(sc.retryable, false);
  assert.equal(sc.status, 204);
  assert.equal(sc.serverResponse, undefined);
  assert.match(result.content[0].text, /did not keep it/);
  assert.match(result.content[0].text, /not an error/);
  assert.equal(calls.length, 1);
});

test('send_feedback on another 2xx is a neutral accepted and passes the server message through', async () => {
  const { result } = await sendFeedback({ status: 201, body: { message: 'thanks' } });
  assert.equal(result.isError, undefined);
  const sc = result.structuredContent;
  assert.equal(sc.outcome, 'accepted');
  assert.equal(sc.recorded, null);
  assert.equal(sc.serverMessage, 'thanks');
  assert.match(result.content[0].text, /accepted the feedback \(HTTP 201\)/);
  assert.match(result.content[0].text, /Server said: thanks/);
});

test('send_feedback on 429 is a retryable rate_limited error with Retry-After', async () => {
  const { result } = await sendFeedback({ status: 429, headers: { 'retry-after': '30' } });
  assert.equal(result.isError, true);
  const sc = result.structuredContent;
  assert.equal(sc.ok, false);
  assert.equal(sc.sent, false);
  assert.equal(sc.reason, 'rate_limited');
  assert.equal(sc.errorClass, 'rate_limited');
  assert.equal(sc.status, 429);
  assert.equal(sc.retryable, true);
  assert.equal(sc.retryAfterSeconds, 30);
  assert.match(sc.nextStep, /30 seconds/);
  assert.match(result.content[0].text, /not sent/i);
});

test('send_feedback on 500 is a retryable server_error', async () => {
  const { result } = await sendFeedback({ status: 500, body: { error: 'boom' } });
  assert.equal(result.isError, true);
  const sc = result.structuredContent;
  assert.equal(sc.reason, 'server_error');
  assert.equal(sc.status, 500);
  assert.equal(sc.retryable, true);
  assert.equal(sc.retryAfterSeconds, undefined);
  assert.equal(sc.serverMessage, 'boom');
  assert.match(result.content[0].text, /Server said: boom/);
  assert.ok(sc.nextStep);
});

test('send_feedback on a timeout is a retryable timeout error with no status', async () => {
  const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
  const { result } = await sendFeedback({ throws: abort });
  assert.equal(result.isError, true);
  const sc = result.structuredContent;
  assert.equal(sc.reason, 'timeout');
  assert.equal(sc.status, null);
  assert.equal(sc.retryable, true);
});

test('send_feedback on a network failure is a retryable network_error', async () => {
  const { result } = await sendFeedback({ throws: new TypeError('fetch failed') });
  assert.equal(result.isError, true);
  const sc = result.structuredContent;
  assert.equal(sc.reason, 'network_error');
  assert.equal(sc.status, null);
  assert.equal(sc.retryable, true);
});

test('send_feedback on 401 or 403 is auth_failed and not retryable', async () => {
  for (const status of [401, 403]) {
    const { result } = await sendFeedback({ status });
    assert.equal(result.isError, true);
    const sc = result.structuredContent;
    assert.equal(sc.errorClass, 'auth_failed');
    assert.equal(sc.reason, 'auth_failed');
    assert.equal(sc.status, status);
    assert.equal(sc.retryable, false);
    assert.equal(sc.sent, false);
  }
});

test('convert_time rejects malformed fields before requesting a conversion', async () => {
  const calls = [];
  const server = makeServer(calls);
  for (const invalid of [
    { from: ['Tokyo'] }, { from: ' ' }, { time: undefined }, { time: ['09:00'] },
    { to: [] }, { to: 'Dubai||Lisbon' }, { to: ' | ' }, { to: ['Dubai', ' '] }, { date: 20261219 }
  ]) {
    const result = await callTool(server, 'convert_time', {
      from: 'New York', to: 'Dubai', time: '09:00', ...invalid
    });
    assert.equal(result.isError, true, JSON.stringify(invalid));
    assert.equal(result.structuredContent.errorClass, 'invalid_params');
    assert.equal(result.structuredContent.nextAction.tool, 'convert_time');
  }
  assert.equal(calls.length, 0);
});

test('convert_time forwards source dates and ordered targets without interpreting the clock locally', async () => {
  const calls = [];
  const server = makeServer(calls);
  for (const [time, date, to] of [
    ['09:00', 'tomorrow', ['Dubai', 'Lisbon']],
    ['3pm', 'next Friday', 'Dubai|Lisbon'],
    ['noon', '2027-03-15', 'Dubai|Lisbon'],
    ['3pm Tuesday', undefined, ['Dubai', 'Lisbon']]
  ]) {
    await callTool(server, 'convert_time', { from: 'New York', time, date, to });
    const { pathname, searchParams } = calls.at(-1).url;
    assert.equal(pathname, '/time/convert');
    assert.equal(searchParams.get('from'), 'New York');
    assert.equal(searchParams.get('to'), 'Dubai|Lisbon');
    assert.equal(searchParams.get('time'), time);
    assert.equal(searchParams.get('date'), date ?? null);
  }
});

test('convert_time keeps the API error and explains how to retry an invalid clock or date', async () => {
  const calls = [];
  const body = { error: 'invalid input', message: 'Invalid source time' };
  const server = makeServer(calls, { fetchImpl: recordingFetch(calls, { status: 400, body }) });
  const result = await callTool(server, 'convert_time', {
    from: 'New York', to: 'Dubai', time: '09:00-10:00', date: 'tomorrow'
  });
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent.error, body);
  assert.equal(result.structuredContent.nextAction.tool, 'convert_time');
  assert.match(result.content[0].text, /Invalid source time/);
  assert.match(result.content[0].text, /09:00/);
  assert.match(result.content[0].text, /YYYY-MM-DD/);
  assert.match(result.content[0].text, /separately/);
});

test('convert_time keeps country hints aligned with their targets', async () => {
  const calls = [];
  const server = makeServer(calls);
  for (const [args, expected] of [
    [{ to: 'London', toCountryCode: 'CA' }, 'CA'],
    [{ to: ['Dubai', 'London'], toCountryCodes: ['', 'CA'] }, '|CA'],
    [{ to: 'Dubai|London', toCountryCodes: 'AE|CA' }, 'AE|CA']
  ]) {
    await callTool(server, 'convert_time', { from: 'New York', time: '09:00', ...args });
    assert.equal(calls.at(-1).url.searchParams.get('toCountryCodes'), expected);
  }
});

test('convert_time gives different retry steps for skipped and repeated local times', async () => {
  for (const [error, date, time, guidance] of [
    ['missing_local_time', '2027-03-14', '02:30', /outside the skipped/i],
    ['ambiguous_local_time', '2027-11-07', '01:30', /which occurrence.*UTC/i]
  ]) {
    const calls = [];
    const server = makeServer(calls, { fetchImpl: recordingFetch(calls, { status: 400, body: { error } }) });
    const result = await callTool(server, 'convert_time', {
      from: 'America/New_York', to: 'Europe/London', time, date
    });
    assert.equal(result.structuredContent.error.error, error);
    assert.match(result.content[0].text, guidance);
    assert.equal(calls.length, 1);
  }
});
