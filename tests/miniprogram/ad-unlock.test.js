const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')

const root = join(__dirname, '..', '..')
const indexJs = readFileSync(join(root, 'pages/index/index.js'), 'utf8')
const unlockFn = readFileSync(join(root, 'cloudfunctions/unlockOutfit/index.js'), 'utf8')

test('首页点击锁定日期走广告解锁当前七日窗口', () => {
  assert.match(indexJs, /createRewardedVideoAd/)
  assert.match(indexJs, /onUnlockWeekByAd/)
  assert.match(indexJs, /refreshUnlockStatus/)
  assert.match(indexJs, /action:\s*'adUnlockWeek'/)
})

test('unlockOutfit 改为按日期记录永久解锁', () => {
  assert.match(unlockFn, /adUnlockWeek/)
  assert.match(unlockFn, /getWeekStatus/)
  assert.match(unlockFn, /collection\('unlocks'\)/)
  assert.match(unlockFn, /targetType:\s*'date'/)
  assert.doesNotMatch(unlockFn, /UNLOCK_COST\s*=\s*10/)
})

test('未开流量主时收掉假门槛：广告不可用不放行，也不留免费解锁后门', () => {
  assert.match(indexJs, /isAdGateEnabled/)
  assert.doesNotMatch(indexJs, /freeUnlockWeek|dev-free-unlock|限时开放/)
  assert.match(indexJs, /广告暂不可用，请稍后再试/)
})

test('锁日期用页面浮层提示，确认后再判登录，点击必有可见反馈', () => {
  const detailJs = readFileSync(join(root, 'pages/detail/detail.js'), 'utf8')
  const indexWxml = readFileSync(join(root, 'pages/index/index.wxml'), 'utf8')
  const detailWxml = readFileSync(join(root, 'pages/detail/detail.wxml'), 'utf8')
  const authJs = readFileSync(join(root, 'utils/auth.js'), 'utf8')

  // 两页的解锁入口改用 setData 显示浮层，不再依赖 wx.showModal（原生弹窗在部分环境被静默吞掉）
  assert.match(indexJs, /onUnlockWeekByAd/)
  assert.match(indexJs, /setData\(\{\s*unlockSheetVisible:\s*true/)
  assert.match(indexJs, /onConfirmUnlock/)
  assert.doesNotMatch(indexJs, /wx\.showModal\(\{/)
  assert.match(detailJs, /promptUnlock/)
  assert.match(detailJs, /setData\(\{\s*unlockSheetVisible:\s*true/)
  assert.match(detailJs, /onConfirmUnlock/)
  assert.doesNotMatch(detailJs, /wx\.showModal\(\{/)

  // 模板里必须有 wx:if 驱动的浮层；徽标为正式文案，不得残留诊断标记 v2
  assert.match(indexWxml, /class="unlock-sheet-mask" wx:if="\{\{unlockSheetVisible\}\}"/)
  assert.match(detailWxml, /class="unlock-sheet-mask" wx:if="\{\{unlockSheetVisible\}\}"/)
  assert.match(indexWxml, /unlock-sheet-badge">穿搭特权</)
  assert.match(detailWxml, /unlock-sheet-badge">穿搭特权</)
  assert.doesNotMatch(indexWxml, /v2/)
  assert.doesNotMatch(detailWxml, /v2/)

  // 确认回调里先判登录、再播广告：登录判断必须存在
  const confirmBody = source => {
    const start = source.indexOf('onConfirmUnlock() {')
    assert.ok(start > -1, 'onConfirmUnlock 必须存在')
    const rest = source.slice(start)
    const end = rest.indexOf('\n  },')
    return end > -1 ? rest.slice(0, end) : rest
  }
  assert.match(confirmBody(indexJs), /isLoggedIn\(\)/)
  assert.match(confirmBody(detailJs), /isLoggedIn\(\)/)

  // 登录态具备本地缓存自愈，避免回跳后 globalData 未同步导致静默
  assert.match(authJs, /getStorageSync\('userInfo'\)/)
  assert.match(authJs, /app\.globalData\.isLogin = true/)
})
