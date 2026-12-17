/**
 * 日期键规范化与换算（纯函数，供详情页 / 日签页共用）
 *
 * 项目里的日期有两套写法：
 * - dateKey：YYYY-MM-DD（数据库、日历接口都用它）
 * - 小程序码 scene：d=YYYYMMDD（compact，节省 scene 的 32 字符额度）
 */

const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/
const DATE_COMPACT_RE = /^\d{4}\d{2}\d{2}$/

/** 把 YYYY-MM-DD / YYYYMMDD 统一成 YYYY-MM-DD；非法输入返回 '' */
function normalizeDateKey(value) {
  const raw = String(value == null ? '' : value).trim()
  if (DATE_ISO_RE.test(raw)) return raw
  if (DATE_COMPACT_RE.test(raw)) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
  }
  return ''
}

/** 当天日期键（本地时区） */
function todayDateKey() {
  const d = new Date()
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0')
  ].join('-')
}

/** dateKey 相对今天偏移几天（dateKey 在未来为正）；非法输入返回 NaN */
function daysFromToday(dateKey) {
  const key = normalizeDateKey(dateKey)
  if (!key) return NaN
  const one = 24 * 60 * 60 * 1000
  const target = new Date(`${key}T00:00:00`).getTime()
  const today = new Date(`${todayDateKey()}T00:00:00`).getTime()
  return Math.round((target - today) / one)
}

/**
 * 生成整月签到日历格子（纯函数，供「我的」页月历渲染）。
 * @param {string} todayStr 今天 YYYY-MM-DD（用云端中国时区日期，避免本地时区偏差）
 * @param {string[]} signedDates 本月已签日期数组
 * @param {{makeUpUsed?:number, makeUpLimit?:number}} options 补签额度
 * @returns {{year:number, month:number, label:string, todayStr:string, cells:Array, canMakeUp:boolean, makeUpUsed:number, makeUpLimit:number}|null}
 *   cell.state: empty(占位) / future(未到) / today(今天待签) / today-signed(今天已签)
 *               / signed(已签) / makeup(可补签) / missed(漏签且额度用尽)
 */
function buildMonthCalendar(todayStr, signedDates, options = {}) {
  const key = normalizeDateKey(todayStr)
  if (!key) return null
  const [year, month] = key.split('-').map(Number)
  const signedSet = new Set((signedDates || []).map(normalizeDateKey).filter(Boolean))
  const makeUpUsed = Number(options.makeUpUsed) || 0
  const makeUpLimit = Number(options.makeUpLimit) || 0
  const canMakeUp = makeUpUsed < makeUpLimit

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  // 以周一为一周起点：JS getUTCDay() 周日=0，转换成 周一=0 … 周日=6
  const firstWeekday = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7

  const cells = []
  for (let i = 0; i < firstWeekday; i++) cells.push({ day: '', date: '', state: 'empty' })
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${key.slice(0, 7)}-${String(d).padStart(2, '0')}`
    let state
    if (date > key) state = 'future'
    else if (date === key) state = signedSet.has(date) ? 'today-signed' : 'today'
    else if (signedSet.has(date)) state = 'signed'
    else state = canMakeUp ? 'makeup' : 'missed'
    cells.push({ day: d, date, state })
  }

  return {
    year,
    month,
    label: `${year}年${month}月`,
    todayStr: key,
    cells,
    canMakeUp,
    makeUpUsed,
    makeUpLimit
  }
}

module.exports = { normalizeDateKey, todayDateKey, daysFromToday, buildMonthCalendar }
