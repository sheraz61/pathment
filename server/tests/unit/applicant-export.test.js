const zlib = require('zlib');
const { models } = require('../../src/db');
const { parseCsv } = require('../../src/utils/csv');
const schemas = require('../../src/validations/intakeValidation');
const exporter = require('../../src/services/applicantExportService');
const { toXlsx, columnName } = require('../../src/utils/xlsx');
const { questionResults, timesAway, csvCell } = exporter;

afterEach(() => jest.restoreAllMocks());

/** Files in a zip, read through its own directory, so a wrong offset or size fails. */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  let at = buf.readUInt32LE(end + 16);
  const files = {};
  for (let i = 0; i < buf.readUInt16LE(end + 10); i += 1) {
    const [packed, size, n] = [buf.readUInt32LE(at + 20), buf.readUInt32LE(at + 24), buf.readUInt16LE(at + 28)];
    const local = buf.readUInt32LE(at + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26);
    const data = zlib.inflateRawSync(buf.subarray(start, start + packed));
    expect(data.length).toBe(size);
    if (zlib.crc32) expect(buf.readUInt32LE(at + 16)).toBe(zlib.crc32(data));
    files[buf.toString('utf8', at + 46, at + 46 + n)] = data.toString('utf8');
    at += 46 + n;
  }
  return files;
}

describe('the Excel file', () => {
  it('writes text as text, numbers as numbers, and drops what Excel refuses', () => {
    const files = unzip(toXlsx([{ name: 'A & B', columns: [{ key: 'a', header: 'Name' }, { key: 'p', header: 'Share', type: 'percent' }], rows: [
      { a: '=1+1 <b>\u0000 حمزه 😀', p: 0.5 }, { a: '\ud83d', p: 'Not submitted' }, { a: 'x'.repeat(40000), p: null }] }]));
    const sheet = files['xl/worksheets/sheet1.xml'];
    expect(files['xl/workbook.xml']).toContain('A &amp; B');
    expect(sheet).toContain('>=1+1 &lt;b&gt; حمزه 😀</t>');
    expect(sheet).not.toMatch(/<f>|\u0000|�/);
    expect(sheet).toContain('<v>0.5</v>');
    expect(sheet).toContain('Not submitted');
    expect(sheet).toContain('ref="A1:B4"');
    expect(sheet.match(/x{1000,}/)[0]).toHaveLength(32767);
  });
  it('names columns past Z', () => expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']));
});

describe('what each question earned', () => {
  const qs = [
    { id: 'pick', type: 'mcq', points: 5, correctOptionIds: ['x'] },
    { id: 'why', type: 'long_text', points: 8 },
    { id: 'say', type: 'audio', points: 7 },
  ];
  const answers = { pick: { optionIds: ['x'] }, why: { text: 'because' } };
  const read = (sub) => Object.fromEntries([...questionResults(qs, { answers, status: 'submitted', ...sub })].map(([k, v]) => [k, [v.score, v.reason]]));

  it('shows the mark and the note, and a blank answer as 0', () => {
    expect(read({ marks: { why: { points: 6.5, note: 'Good\nplan' } } })).toEqual({ pick: [5, 'Right'], why: [6.5, 'Good plan'], say: [0, 'No answer'] });
  });
  it('says an answer is waiting instead of guessing', () => {
    expect(read({ aiDraft: { perQuestion: { why: { suggestedPoints: 4 } } } }).why).toEqual(['Not reviewed yet', '']);
  });
  it('uses AI points only when they are the ones in the final score', () => {
    const aiDraft = { perQuestion: { why: { suggestedPoints: 4, note: 'Vague' } } };
    expect(read({ status: 'graded', totalScore: '9.00', aiDraft }).why).toEqual([4, 'AI: Vague']);
    expect(read({ status: 'graded', totalScore: '12.00', aiDraft }).why).toEqual(['Only a total was given', '']);
  });
});

it('counts one leave once, with the longer time when a return is reported twice', () => {
  const left = { type: 'left_assessment', at: '2026-01-01T10:00:00Z' };
  expect(timesAway([
    left, left, { type: 'returned_to_assessment', at: '2026-01-01T10:00:05Z', meta: { awayMs: 5000 } },
    { type: 'returned_to_assessment', at: '2026-01-01T10:00:09Z', meta: { awayMs: 9000 } }, { type: 'left_assessment', at: '2026-01-01T10:05:00Z' },
  ])).toEqual({ times: 2, ms: 9000 });
});

it('keeps an answer from running as a formula in a CSV, and leaves phone numbers alone', () => {
  expect(['=HYPERLINK("x")', '@a', '-cmd', '+92 300 1234567', 'plain', 7].map((v) => csvCell(v))).toEqual(['\'=HYPERLINK("x")', "'@a", "'-cmd", '+92 300 1234567', 'plain', 7]);
});

describe('an intake', () => {
  const questions = [
    { id: 'pick', type: 'mcq', prompt: 'Pick', points: 5, position: 0, options: [{ id: 'x', label: 'Right one' }], correctOptionIds: ['x'] },
    { id: 'say', type: 'audio', prompt: 'Say it', points: 5, position: 1 },
  ];
  const cohort = {
    id: 'c1', name: 'Autumn', passThreshold: '70.00', timezone: 'Asia/Karachi',
    intakeFormSchema: [{ key: 'gender', label: 'Gender', profileKey: 'gender' }, { key: 'why', label: 'Why apply?' }],
  };
  const person = (id, over = {}) => ({
    id, email: `${id}@test.com`, firstName: id, lastName: 'Test', status: 'under_review', assignedAssessmentId: 'p1', assessmentScore: null,
    createdAt: '2026-01-01T08:00:00Z', responses: { gender: 'female', why: `=${id} wants it`, extraKey: ['a', 'b'] }, ...over,
  });
  const everyone = [person('done', { assessmentScore: '9.00' }), person('waiting'), person('new', { status: 'pending' })];
  const sat = (applicationId, over = {}) => ({
    id: `s-${applicationId}`, applicationId, assessmentId: 'p1', status: 'submitted', startedAt: '2026-01-01T09:00:00Z', submittedAt: '2026-01-01T09:30:00Z', autoScore: '5.00', maxScore: '10.00',
    answers: { pick: { optionIds: ['x'] }, say: { videoUrl: 'https://files.test/a.webm', transcript: 'What I said' } }, ...over,
  });
  const papers = [
    sat('done', { status: 'graded', totalScore: '9.00', marks: { say: { points: 4, note: 'Clear' } }, proctorLog: [{ type: 'left_assessment', at: '2026-01-01T09:05:00Z' }] }),
    sat('waiting'),
    // A paper from the level they held before: never shown in place of the current one.
    sat('done', { id: 'old', assessmentId: 'p0', submittedAt: '2026-01-02T09:30:00Z' }),
  ];
  const among = (list, key) => async ({ where }) => list.filter((r) => !where[key] || where[key].includes(r[key]));

  beforeEach(() => {
    jest.spyOn(models.Cohort, 'findByPk').mockResolvedValue(cohort);
    jest.spyOn(models.Application, 'findAll').mockImplementation(among(everyone, 'id'));
    jest.spyOn(models.AssessmentSubmission, 'findAll').mockImplementation(async ({ where }) => papers.filter((s) => (where.id || [s.id]).includes(s.id) && (where.applicationId || [s.applicationId]).includes(s.applicationId)));
    jest.spyOn(models.Assessment, 'findAll').mockResolvedValue([{ id: 'p1', title: 'Entry', proctored: true, questions }]);
  });
  const group = (out, key) => out.groups.find((g) => g.key === key);

  it('looks for people inside this intake only', async () => {
    await exporter.preview('c1', { ids: ['done'] });
    expect(models.Application.findAll.mock.calls[0][0].where).toEqual({ cohortId: 'c1', id: ['done'] });
  });

  it('offers only what there is, with the form\'s own questions', async () => {
    const out = await exporter.preview('c1', { ids: ['new'] });
    expect(group(out, 'profile').columns.map((c) => c.label)).toContain('Gender');
    expect(group(out, 'form').columns.map((c) => c.label)).toEqual(['Why apply?', 'Extra Key']);
    for (const key of ['assessment', 'questions', 'check']) expect(group(out, key).available).toBe(false);
    expect(group(out, 'check').sensitive).toBe(true);
    expect(out.sheets).toEqual([]);
  });

  it('says why a score is missing, keeps the order asked for, and gives answers their own sheet', async () => {
    const out = await exporter.preview('c1', { ids: ['new', 'waiting', 'done'], columns: ['name', 'final', 'percent', 'result', 'question:say'] });
    const [main, answers] = out.sheets;
    expect(main.rows).toEqual([
      ['new Test', ...Array(4).fill('Not submitted')],
      ['waiting Test', ...Array(4).fill('Not reviewed yet')],
      ['done Test', 9, 0.9, 'Passed', 4],
    ]);
    expect(answers.total).toBe(2);
    expect(answers.rows[1]).toEqual(['done Test', 'done@test.com', 2, 'Say it', 'What I said', 'https://files.test/a.webm', 4, 5, 'Clear']);
  });

  it('writes both files, with one flat CSV that is safe to open', async () => {
    const columns = ['name', 'submitted', 'form:why', 'left', 'question:say'];
    const xlsx = await exporter.file('c1', { ids: ['done'], columns, format: 'xlsx' });
    expect(xlsx.filename).toMatch(/^applicants-autumn-.*\.xlsx$/);
    expect(Object.keys(unzip(xlsx.body))).toContain('xl/worksheets/sheet2.xml');
    const { rows } = parseCsv((await exporter.file('c1', { ids: ['done', 'new'], columns, format: 'csv' })).body);
    expect(Object.values(rows[0])).toEqual(['done Test', "'=done wants it", '2026-01-01 14:30', 'What I said', '4', 'Clear', '1']);
    expect(rows).toHaveLength(2);
  });

  it('says when a spoken question was typed, or left blank', async () => {
    papers[1].answers = { say: { text: 'I wrote this' } };
    const answersOf = async () => (await exporter.preview('c1', { ids: ['waiting'], columns: ['question:pick', 'question:say'] })).sheets[1].rows.map((r) => r[4]);
    expect(await answersOf()).toEqual(['No answer', 'Typed: I wrote this']);
  });

  it('refuses an empty choice', async () => {
    await expect(exporter.file('c1', { ids: ['stranger'], columns: ['name'] })).rejects.toThrow('Nobody matches');
    await expect(exporter.file('c1', { ids: ['done'], columns: ['nonsense'] })).rejects.toThrow('at least one column');
    expect(schemas.exportFile.validate({ columns: [] }).error).toBeTruthy();
    expect(schemas.exportFile.validate({ ids: [], columns: ['name'] }).error).toBeTruthy();
  });
});
