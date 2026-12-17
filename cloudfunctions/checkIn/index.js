/**
 * 云函数 - checkIn
 * 功能：
 * 1. 每日签到固定获得 1 积分
 * 2. 连续签到阶梯奖励（满 3 天 +1，满 7 天 +2）
 * 3. 完整观看激励视频后，按递减概率获得 2～5 倍当日积分
 * 4. 观看激励视频补签本月漏签日期（每月最多 3 次，补基础 1 分且不计入连续）
 */
const cloud = require('wx-server-sdk')
const { drawMultiplier } = require('./multiplier')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
const BASE_POINTS = 1
// 补签规则：本月内漏签可补，每月最多 3 次，补基础 1 分且不计入连续天数
const MAKE_UP_LIMIT = 3

function getChinaDateString(offset = 0) {
  const base = Date.now() + 8 * 60 * 60 * 1000 + offset * 24 * 60 * 60 * 1000
  const chinaTime = new Date(base)
  const year = chinaTime.getUTCFullYear()
  const month = String(chinaTime.getUTCMonth() + 1).padStart(2, '0')
  const day = String(chinaTime.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function prevDateStr(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000)
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

// 连续签到阶梯：满 3 天 +1，满 7 天再 +2
function computeStreakBonus(streak) {
  if (streak >= 7) return 2
  if (streak >= 3) return 1
  return 0
}

// 从 anchor 往前连续签到的天数（dateSet 为已签到的日期集合）
function computeStreak(dateSet, anchor) {
  let streak = 0
  let cursor = anchor
  while (dateSet.has(cursor)) {
    streak += 1
    cursor = prevDateStr(cursor)
  }
  return streak
}

async function getUserCheckinDates(openid, limit = 120) {
  const res = await db.collection('checkins')
    .where({ _openid: openid })
    .field({ date: true })
    .orderBy('date', 'desc')
    .limit(limit)
    .get()
  return new Set(res.data.map(item => item.date))
}

async function handleCheckIn(openid, todayStr) {
  const userRes = await db.collection('users').where({ _openid: openid }).limit(1).get()
  if (userRes.data.length === 0) {
    return { success: false, msg: '请先登录' }
  }

  const existed = await db.collection('checkins').where({
    _openid: openid,
    date: todayStr
  }).limit(1).get()
  if (existed.data.length > 0) {
    return {
      success: false,
      alreadyChecked: true,
      bonusClaimed: !!existed.data[0].bonusClaimed,
      msg: '今日已签到'
    }
  }

  const user = userRes.data[0]

  // 基于已提交数据 + 今天，重算连续天数（事务内写入尚未提交，故在事务外先算）
  const priorSet = await getUserCheckinDates(openid)
  priorSet.add(todayStr)
  const streakCount = computeStreak(priorSet, todayStr)
  const streakBonus = computeStreakBonus(streakCount)
  const totalPoints = BASE_POINTS + streakBonus

  const checkinId = `${openid}_${todayStr}`
  return db.runTransaction(async transaction => {
    const checkinRef = transaction.collection('checkins').doc(checkinId)
    let checkinExists = false
    try {
      const checkinRes = await checkinRef.get()
      checkinExists = !!checkinRes.data
    } catch (err) {
      checkinExists = false
    }

    if (checkinExists) {
      return { success: false, alreadyChecked: true, msg: '今日已签到' }
    }

    await checkinRef.set({
      data: {
        _openid: openid,
        date: todayStr,
        points: totalPoints,
        basePoints: BASE_POINTS,
        streakBonus,
        streakCount,
        bonusClaimed: false,
        createTime: db.serverDate()
      }
    })
    await transaction.collection('users').doc(user._id).update({
      data: {
        points: _.inc(totalPoints),
        totalPoints: _.inc(totalPoints),
        streakCount,
        lastCheckInDate: todayStr
      }
    })

    return {
      success: true,
      addPoints: totalPoints,
      points: (user.points || 0) + totalPoints,
      streakCount,
      streakBonus,
      canClaimAdBonus: true
    }
  })
}

async function handleClaimBonus(openid, todayStr) {
  const [checkinRes, userRes] = await Promise.all([
    db.collection('checkins').where({ _openid: openid, date: todayStr }).limit(1).get(),
    db.collection('users').where({ _openid: openid }).limit(1).get()
  ])

  if (checkinRes.data.length === 0) {
    return { success: false, msg: '请先完成今日签到' }
  }
  if (userRes.data.length === 0) {
    return { success: false, msg: '请先登录' }
  }

  const checkin = checkinRes.data[0]
  const user = userRes.data[0]
  const multiplier = drawMultiplier()
  const bonusPoints = BASE_POINTS * (multiplier - 1)

  return db.runTransaction(async transaction => {
    const latestCheckin = await transaction.collection('checkins').doc(checkin._id).get()

    if (latestCheckin.data.bonusClaimed) {
      return {
        success: false,
        alreadyClaimed: true,
        multiplier: latestCheckin.data.multiplier,
        msg: '今日翻倍奖励已领取'
      }
    }

    await transaction.collection('checkins').doc(checkin._id).update({
      data: {
        bonusClaimed: true,
        multiplier,
        bonusPoints,
        totalAwardPoints: BASE_POINTS + bonusPoints,
        bonusTime: db.serverDate()
      }
    })
    await transaction.collection('users').doc(user._id).update({
      data: {
        points: _.inc(bonusPoints),
        totalPoints: _.inc(bonusPoints)
      }
    })

    return {
      success: true,
      multiplier,
      bonusPoints,
      totalAwardPoints: BASE_POINTS + bonusPoints,
      points: (user.points || 0) + bonusPoints
    }
  })
}

// 本月补签已用次数（makeUp:true 且日期落在本月）
async function countMakeUpsThisMonth(openid, monthPrefix) {
  const monthStart = `${monthPrefix}-01`
  const monthEnd = `${monthPrefix}-31`
  const res = await db.collection('checkins').where({
    _openid: openid,
    makeUp: true,
    date: _.gte(monthStart).and(_.lte(monthEnd))
  }).count()
  return res.total || 0
}

async function handleMakeUp(openid, todayStr, targetDate) {
  // 缺省回退昨天，兼容尚未传 date 的旧客户端；新前端按日历点选传入指定日期
  const wanted = targetDate || getChinaDateString(-1)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(wanted)) {
    return { success: false, msg: '补签日期格式不正确' }
  }
  const monthPrefix = todayStr.slice(0, 7)
  if (wanted.slice(0, 7) !== monthPrefix) {
    return { success: false, msg: '只能补签本月内的日期' }
  }
  // 只补过去日期，今天请走正常签到
  if (wanted >= todayStr) {
    return { success: false, msg: '今天请直接签到，不能补签' }
  }

  const userRes = await db.collection('users').where({ _openid: openid }).limit(1).get()
  if (userRes.data.length === 0) {
    return { success: false, msg: '请先登录' }
  }

  const makeUpUsed = await countMakeUpsThisMonth(openid, monthPrefix)
  if (makeUpUsed >= MAKE_UP_LIMIT) {
    return {
      success: false,
      makeUpLimitReached: true,
      msg: `本月补签次数已用完（每月${MAKE_UP_LIMIT}次）`
    }
  }

  const existed = await db.collection('checkins').where({
    _openid: openid,
    date: wanted
  }).limit(1).get()
  if (existed.data.length > 0) {
    return { success: false, msg: '该日期已签到或已补签' }
  }

  const user = userRes.data[0]
  const checkinId = `${openid}_${wanted}`
  return db.runTransaction(async transaction => {
    const checkinRef = transaction.collection('checkins').doc(checkinId)
    let checkinExists = false
    try {
      const checkinRes = await checkinRef.get()
      checkinExists = !!checkinRes.data
    } catch (err) {
      checkinExists = false
    }
    if (checkinExists) {
      return { success: false, msg: '该日期已补签' }
    }

    // 补签只补基础 1 分：不带阶梯奖励、不写 streakCount、不更新 lastCheckInDate，
    // 也不再开放翻倍（bonusClaimed:true），避免靠补签刷连续天数与积分。
    await checkinRef.set({
      data: {
        _openid: openid,
        date: wanted,
        points: BASE_POINTS,
        basePoints: BASE_POINTS,
        streakBonus: 0,
        bonusClaimed: true,
        makeUp: true,
        createTime: db.serverDate()
      }
    })
    await transaction.collection('users').doc(user._id).update({
      data: {
        points: _.inc(BASE_POINTS),
        totalPoints: _.inc(BASE_POINTS)
      }
    })

    return {
      success: true,
      addPoints: BASE_POINTS,
      points: (user.points || 0) + BASE_POINTS,
      madeUpDate: wanted,
      makeUpUsed: makeUpUsed + 1,
      makeUpLimit: MAKE_UP_LIMIT
    }
  })
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const todayStr = getChinaDateString()
  const action = event.action || 'checkIn'

  try {
    if (action === 'claimAdBonus') {
      return await handleClaimBonus(OPENID, todayStr)
    }
    if (action === 'makeUpCheckIn') {
      return await handleMakeUp(OPENID, todayStr, event.date)
    }
    return await handleCheckIn(OPENID, todayStr)
  } catch (err) {
    console.error('签到操作失败:', err)
    return { success: false, msg: '签到失败，请稍后重试' }
  }
}
