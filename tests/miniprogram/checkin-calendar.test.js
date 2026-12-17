const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')

const root = join(__dirname, '..', '..')
const { buildMonthCalendar } = require(join(root, 'utils/date-key.js'))
const checkInJs = readFileSync(join(root, 'cloudfunctions/checkIn/index.js'), 'utf8')
const profileJs = readFileSync(join(root, 'cloudfunctions/getUserProfile/index.js'), 'utf8')
const mineJs = readFileSync(join(root, 'pages/mine/mine.js'), 'utf8')
const mineWxml = readFileSync(join(root, 'pages/mine/mine.wxml'), 'utf8')

test('buildMonthCalendar：整月格子 + 四种核心状态正确', () => {
  const cal = buildMonthCalendar('2026-12-17', ['2026-12-01', '2026-12-02', '2026-12-17'], {
    makeUpUsed: 0,
    makeUpLimit: 3
  })
  assert.equal(cal.label, '2026年12月')
  assert.equal(cal.todayStr, '2026-12-17')
  const byDate = Object.fromEntries(cal.cells.map(c => [c.date, c.state]))
  assert.equal(byDate['2026-12-01'], 'signed')       // 已签
  assert.equal(byDate['2026-12-17'], 'today-signed') // 今天已签
  assert.equal(byDate['2026-12-03'], 'makeup')       // 漏签且额度充足 → 可补
  assert.equal(byDate['2026-12-31'], 'future')       // 未来
  // 2026-12-01 是周二，周一占位 1 个
  assert.equal(cal.cells.filter(c => c.state === 'empty').length, 1)
})

test('buildMonthCalendar：补签额度用尽后漏签日变 missed，不再可补', () => {
  const cal = buildMonthCalendar('2026-12-17', [], { makeUpUsed: 3, makeUpLimit: 3 })
  assert.equal(cal.canMakeUp, false)
  assert.equal(cal.cells.find(c => c.date === '2026-12-03').state, 'missed')
  assert.equal(cal.cells.some(c => c.state === 'makeup'), false)
})

test('buildMonthCalendar：今天未签显示 today 待签态', () => {
  const cal = buildMonthCalendar('2026-12-17', [], { makeUpUsed: 0, makeUpLimit: 3 })
  assert.equal(cal.cells.find(c => c.date === '2026-12-17').state, 'today')
})

test('云端补签：接受指定日期、本月内、每月3次上限、补1分不计连续', () => {
  assert.match(checkInJs, /MAKE_UP_LIMIT = 3/)
  // main 把 event.date 透传给 handleMakeUp
  const mainBody = checkInJs.slice(checkInJs.indexOf('exports.main'))
  assert.match(mainBody, /handleMakeUp\(OPENID, todayStr, event\.date\)/)
  // 指定日期校验：本月 + 过去
  assert.match(checkInJs, /wanted\.slice\(0, 7\) !== monthPrefix/)
  assert.match(checkInJs, /wanted >= todayStr/)
  // 次数上限
  assert.match(checkInJs, /makeUpUsed >= MAKE_UP_LIMIT/)
  assert.match(checkInJs, /countMakeUpsThisMonth/)
  // 补签只补基础分、写 makeUp 标记、不再翻倍
  assert.match(checkInJs, /points: BASE_POINTS,[\s\S]{0,200}makeUp: true/)
  assert.match(checkInJs, /bonusClaimed: true/)
  // 关键：补签不写 lastCheckInDate / streakCount 字段（排除注释行）
  const funcBody = checkInJs.slice(checkInJs.indexOf('async function handleMakeUp'))
  const codeLines = funcBody.split('\n').filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
  const code = codeLines.join('\n')
  assert.doesNotMatch(code, /lastCheckInDate:/)
  assert.doesNotMatch(code, /streakCount:/)
})

test('getUserProfile：返回整月签到数据与补签额度', () => {
  assert.match(profileJs, /MAKE_UP_LIMIT = 3/)
  assert.match(profileJs, /monthCheckinRes/)
  assert.match(profileJs, /monthCheckins = monthCheckinRes\.data\.map/)
  assert.match(profileJs, /makeUpUsed = monthCheckinRes\.data\.filter/)
  assert.match(profileJs, /makeUpLimit: MAKE_UP_LIMIT/)
  assert.match(profileJs, /todayChecked = !!todayRecord/)
})

test('我的页：月历卡片接线完整，旧「补签昨日」入口已移除', () => {
  assert.match(mineJs, /buildMonthCalendar/)
  assert.match(mineJs, /calendar: null/)
  assert.match(mineJs, /onMakeUpCheckIn\(e\)/)
  assert.match(mineJs, /dataset\.date/)
  assert.match(mineJs, /cell\.state !== 'makeup'/) // 只允许点漏签格
  assert.match(mineJs, /playAdFor/)
  assert.match(mineJs, /data: \{ action: 'makeUpCheckIn', date \}/)
  assert.match(mineJs, /rebuildCalendarAfterMakeUp/)
  assert.match(mineWxml, /class="calendar-grid"/)
  assert.match(mineWxml, /calendar-cell--\{\{item\.state\}\}/)
  assert.match(mineWxml, /bindtap="onMakeUpCheckIn"/)
  // 旧入口彻底移除
  assert.doesNotMatch(mineWxml, /补签昨日/)
  assert.doesNotMatch(mineWxml, /makeup-entry/)
})
