/**
 * 云函数 - getUserProfile
 * 功能：获取用户资料、积分、签到状态、收藏列表
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
// Skyline 下 <image> 不支持 cloud://，返回前统一换成 https 临时链接
const { resolveImages } = require('./cloud-urls')
// 与 checkIn 云函数保持一致：补签每月上限
const MAKE_UP_LIMIT = 3

exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext()
  const today = new Date(Date.now() + 8 * 60 * 60 * 1000)
  const todayStr = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`

  try {
    // 查询用户信息
    const userRes = await db.collection('users').where({
      _openid: OPENID
    }).get()

    const user = userRes.data[0] || null

    // 头像可能是 cloud:// 文件 ID，Skyline 下 <image> 直接渲染会失败，这里换成 https
    if (user) await resolveImages(user)

    // 一次查出本月全部签到记录，供「我的」页月历渲染；一个月最多 31 条，limit 40 足够
    const monthPrefix = todayStr.slice(0, 7)
    const monthCheckinRes = await db.collection('checkins').where({
      _openid: OPENID,
      date: _.gte(`${monthPrefix}-01`).and(_.lte(`${monthPrefix}-31`))
    }).limit(40).get()
    const monthCheckins = monthCheckinRes.data.map(item => item.date)
    const makeUpUsed = monthCheckinRes.data.filter(item => item.makeUp === true).length

    // 今日签到状态从本月记录里派生，避免重复查库
    const todayRecord = monthCheckinRes.data.find(item => item.date === todayStr)
    const todayChecked = !!todayRecord
    const todayBonusClaimed = todayChecked ? !!todayRecord.bonusClaimed : false

    // 兼容旧字段：canMakeUp 表示「本月还有补签额度且存在历史签到」
    const lastCheckInDate = user?.lastCheckInDate || ''
    const canMakeUp = !!lastCheckInDate && makeUpUsed < MAKE_UP_LIMIT

    // 查询收藏列表（关联穿搭数据）
    const collectRes = await db.collection('collections').where({
      _openid: OPENID
    }).orderBy('createTime', 'desc').get()

    // 提取收藏的穿搭ID列表并查询穿搭信息
    const outfitIds = collectRes.data.map(item => item.outfitId)
    let collections = []
    if (outfitIds.length > 0) {
      const outfitsRes = await db.collection('outfits').where({
        _id: db.command.in(outfitIds)
      }).field({
        title: true,
        coverUrl: true,
        tags: true
      }).get()
      collections = await resolveImages(outfitsRes.data)
    }

    return {
      user,
      todayChecked,
      todayBonusClaimed,
      streakCount: user?.streakCount || 0,
      canMakeUp,
      // 月历签到新增字段
      todayStr,
      monthCheckins,
      makeUpUsed,
      makeUpLimit: MAKE_UP_LIMIT,
      collections
    }
  } catch (err) {
    console.error('获取用户资料失败:', err)
    return {
      user: null,
      todayChecked: false,
      todayBonusClaimed: false,
      canMakeUp: false,
      todayStr,
      monthCheckins: [],
      makeUpUsed: 0,
      makeUpLimit: MAKE_UP_LIMIT,
      collections: []
    }
  }
}
