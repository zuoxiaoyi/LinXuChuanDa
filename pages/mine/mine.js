const app = getApp()
const { isLoggedIn, requireLogin } = require('../../utils/auth')
const { toDisplayUrl, safePlaceholder, isDefaultWxAvatar } = require('../../utils/cloudfile')
const { withShare, isSinglePageMode } = require('../../utils/share')
const { isAdGateEnabled } = require('../../utils/ad-gate')
const { buildMonthCalendar } = require('../../utils/date-key')

// 后台「内容配置 → 灵序穿搭简介」未发布或请求失败时的本地兜底文案。
// 必须与后台已发布版本保持一致，且不含风水 / 运势等审核敏感表述。
const DEFAULT_INTRO = '灵序穿搭，每天告诉你穿什么颜色。结合天气、节气与色彩美学，提供未来 7 天顺时穿搭建议、当日宜穿色与多套搭配参考，支持收藏与穿搭日历。每天打开看一眼，出门不再纠结。'

Page(withShare({
  data: {
    userInfo: null,
    points: 0,
    todayChecked: false,
    todayBonusClaimed: false,
    streakCount: 0,
    canMakeUp: false,
    // 月历签到：整月日期格子 + 本月补签额度
    calendar: null,
    todayStr: '',
    makeUpUsed: 0,
    makeUpLimit: 3,
    // 未开流量主时隐藏「看广告翻倍」入口，避免出现点了领不到的假门槛
    adGateEnabled: false,
    collectedList: [],
    loading: false,
    error: '',
    isLogin: false,
    dockVisible: false,
    dockThreshold: 0,
    dockTop: 0,
    // scroll-top 只用于「返回时被意外归零」的兜底恢复，平时不随滚动 setData
    scrollTop: 0,
    introText: DEFAULT_INTRO
  },

  onLoad() {
    this.profileLoaded = false
    this.lastScrollTop = 0
    this.savedScrollTop = 0
    this.setData({ adGateEnabled: isAdGateEnabled() })
    this.initRewardedVideoAd()
    // 简介不常变，进页面取一次即可；公开接口免登录，失败时静默保留本地兜底文案
    this.loadIntro()
  },

  async loadIntro() {
    try {
      const res = await wx.cloud.callFunction({
        name: 'adminApi',
        data: {
          action: 'content.publicGet',
          payload: { key: 'about', locale: 'zh-CN' }
        }
      })
      const content = res.result?.data?.content
      if (res.result?.success && content) {
        this.setData({ introText: content })
      }
    } catch (error) {
      console.warn('加载灵序穿搭简介失败，使用本地兜底文案', error)
    }
  },

  onReady() {
    this.measureDock()
  },

  /**
   * 进入详情页时锁住当前滚动位置。
   * 返回后 onShow 会刷新数据，若刷新触发了 scroll 事件，lastScrollTop 可能被写成 0，
   * 所以恢复必须用 onHide 时冻结下来的 savedScrollTop，而不是实时的 lastScrollTop。
   */
  onHide() {
    if (typeof this.lastScrollTop === 'number') this.savedScrollTop = this.lastScrollTop
  },

  // 量「积分卡底边」在 scroll-view 内容坐标系里的绝对位置。
  // boundingClientRect 相对视口，需加上当前 scrollTop、减去滚动容器视口 top，
  // 这样得到的阈值与机型、rpx 换算无关。
  measureDock() {
    const query = wx.createSelectorQuery().in(this)
    query.select('#dockAnchor').boundingClientRect()
    query.select('.page-scroll').boundingClientRect()
    query.select('.page-scroll').scrollOffset()
    query.exec((res) => {
      const [anchor, scroller, offset] = res || []
      if (!anchor || !scroller || !offset) return
      const threshold = Math.max(0, offset.scrollTop + anchor.top - scroller.top)
      this.setData({
        dockThreshold: threshold,
        dockTop: scroller.top
      })
    })
  },

  // 滚过阈值 → 刘海浮出；反向滚回阈值下方（留 16px 滞回防抖）→ 刘海消失。
  // 头部固定后收藏内容仍由同一个 scroll-view 滚动，即「局部滚动」的效果，
  // 不引入嵌套 scroll-view，避免小程序滚动手势互相抢锁。
  onScroll(e) {
    const scrollTop = e.detail.scrollTop || 0
    this.lastScrollTop = scrollTop
    const threshold = this.data.dockThreshold
    if (!threshold) return
    const visible = this.data.dockVisible
      ? scrollTop >= threshold - 16
      : scrollTop >= threshold
    if (visible !== this.data.dockVisible) this.setData({ dockVisible: visible })
  },

  noop() {},

  onUnload() {
    if (!this.rewardedVideoAd) return
    if (this.handleAdClose) this.rewardedVideoAd.offClose(this.handleAdClose)
    if (this.handleAdError) this.rewardedVideoAd.offError(this.handleAdError)
  },

  // 统一播放激励视频：看完(isEnded)执行 onDone，中途关闭给提示
  playAdFor(onDone) {
    if (!this.rewardedVideoAd) {
      wx.showToast({ title: '广告暂不可用，请稍后再试', icon: 'none' })
      return
    }
    this.pendingAdDone = onDone
    this.rewardedVideoAd.show().catch(() => {
      this.rewardedVideoAd.load()
        .then(() => this.rewardedVideoAd.show())
        .catch(err => {
          console.error('激励视频展示失败:', err)
          wx.showToast({ title: '广告暂不可用，请稍后再试', icon: 'none' })
          this.pendingAdDone = null
        })
    })
  },

  onShow() {
    const loggedIn = isLoggedIn()
    // 本地缓存里的 avatarUrl 可能是 cloud://（Skyline 下 <image> 无法显示），
    // 首屏先回退到内置占位头像，等 loadUserData 换到 https 临时链接后再刷新
    const cached = loggedIn ? app.globalData.userInfo : null
    this.setData({
      isLogin: loggedIn,
      userInfo: cached
        ? {
            ...cached,
            avatarUrl: safePlaceholder(cached.avatarUrl, '/images/icons/user.png')
          }
        : null
    })
    if (loggedIn) {
      // 已渲染过一次就静默刷新：不切 loading 态、不卸载收藏列表 DOM，
      // 从详情页返回时 scroll-view 的滚动位置会自然保留，也不会有「重新加载」的转圈。
      this.loadUserData({ silent: !!this.profileLoaded })
    } else {
      this.profileLoaded = false
      this.lastScrollTop = 0
      this.savedScrollTop = 0
      this.setData({
        userInfo: null,
        points: 0,
        todayChecked: false,
        todayBonusClaimed: false,
        calendar: null,
        todayStr: '',
        makeUpUsed: 0,
        collectedList: [],
        loading: false,
        error: '',
        dockVisible: false,
        scrollTop: 0
      }, () => this.measureDock())
    }
  },

  async loadUserData({ silent = false } = {}) {
    if (!silent) this.setData({ loading: true, error: '' })
    try {
      const res = await wx.cloud.callFunction({ name: 'getUserProfile' })
      const result = res.result || {}
      const user = result.user

      if (!user) {
        throw new Error('用户资料不存在')
      }

      // Skyline 下 <image> 不支持 cloud://，统一换成 https 临时链接；
      // 微信默认头像（qlogo.cn）视为无自定义头像，直接回退本地占位图，避免依赖外部域名白名单
      const avatarUrl = isDefaultWxAvatar(user.avatarUrl)
        ? ''
        : await toDisplayUrl(user.avatarUrl)
      const displayUser = {
        ...user,
        avatarUrl: avatarUrl || '/images/icons/user.png'
      }

      const todayStr = result.todayStr || ''
      const makeUpUsed = result.makeUpUsed || 0
      const makeUpLimit = result.makeUpLimit || 3
      const calendar = buildMonthCalendar(todayStr, result.monthCheckins || [], {
        makeUpUsed,
        makeUpLimit
      })
      this.setData({
        userInfo: displayUser,
        points: user.points || 0,
        todayChecked: !!result.todayChecked,
        todayBonusClaimed: !!result.todayBonusClaimed,
        streakCount: result.streakCount || 0,
        canMakeUp: !!result.canMakeUp,
        todayStr,
        makeUpUsed,
        makeUpLimit,
        calendar,
        collectedList: result.collections || []
      }, () => this.measureDock())
      this.profileLoaded = true

      app.globalData.points = user.points || 0
      app.globalData.userInfo = {
        nickName: user.nickName,
        avatarUrl: user.avatarUrl // 存原始值（cloud:// 或 http），展示时再转换
      }
      wx.setStorageSync('userInfo', app.globalData.userInfo)
    } catch (err) {
      console.error('加载用户数据失败:', err)
      if (silent) {
        // 静默刷新失败就沿用上一屏内容，绝不切到错误卡片把收藏列表卸载掉
        console.warn('[mine] 静默刷新失败，保留上次资料与滚动位置')
      } else {
        this.setData({ error: '个人资料加载失败，请稍后重试' })
      }
    } finally {
      if (!silent) this.setData({ loading: false }, () => this.measureDock())
      // 兜底：万一内容重排把滚动位置顶回 0，用离开前冻结的位置恢复
      wx.nextTick(() => this.restoreScrollPosition())
    }
  },

  restoreScrollPosition() {
    const target = this.savedScrollTop || 0
    if (target <= 0) return
    const query = wx.createSelectorQuery().in(this)
    query.select('.page-scroll').scrollOffset()
    query.exec(res => {
      const current = (res && res[0] && res[0].scrollTop) || 0
      if (target - current <= 8) return
      // scroll-top 只在值变化时生效；连续两次返回且目标相同，用 0.5px 抖动触发
      const next = Number(this.data.scrollTop) === target ? target - 0.5 : target
      this.setData({ scrollTop: next })
    })
  },

  async onCheckIn() {
    if (!requireLogin('登录后才能签到领取积分')) return
    if (this.data.todayChecked) {
      wx.showToast({ title: '今日已签到', icon: 'none' })
      return
    }

    try {
      const res = await wx.cloud.callFunction({ name: 'checkIn' })
      const result = res.result || {}
      if (result.success) {
        this.setData({
          todayChecked: true,
          todayBonusClaimed: false,
          points: result.points,
          streakCount: result.streakCount || this.data.streakCount + 1
        })
        app.globalData.points = result.points
        this.showBonusOffer()
      } else {
        if (result.alreadyChecked) {
          this.setData({
            todayChecked: true,
            todayBonusClaimed: !!result.bonusClaimed
          })
        }
        wx.showToast({ title: result.msg || '签到失败', icon: 'none' })
      }
    } catch (err) {
      console.error('签到失败:', err)
      wx.showToast({ title: '签到失败，请重试', icon: 'none' })
    }
  },

  showBonusOffer() {
    // 未开流量主时不弹「看广告翻倍」，避免点了却领不到的空头承诺
    if (!isAdGateEnabled()) return
    wx.showModal({
      title: '签到成功 +1积分',
      content: '观看一段激励视频，可随机获得2～5倍签到积分。倍数越高，抽中概率越低。',
      cancelText: '暂不翻倍',
      confirmText: '看广告翻倍',
      success: ({ confirm }) => {
        if (confirm) this.onWatchCheckInAd()
      }
    })
  },

  initRewardedVideoAd() {
    // 朋友圈单页模式禁用 wx.createRewardedVideoAd；未开流量主时不创建广告实例
    if (isSinglePageMode() || !isAdGateEnabled()) return
    const adUnitId = app.globalData.rewardedVideoAdUnitId
    if (!adUnitId || !wx.createRewardedVideoAd) return

    this.rewardedVideoAd = wx.createRewardedVideoAd({ adUnitId })
    this.handleAdClose = (res) => {
      if (res === undefined || res.isEnded) {
        const done = this.pendingAdDone
        this.pendingAdDone = null
        if (typeof done === 'function') done()
      } else {
        this.pendingAdDone = null
        wx.showToast({ title: '完整观看广告后才能领取', icon: 'none' })
      }
    }
    this.handleAdError = (err) => {
      console.error('激励视频加载失败:', err)
      wx.showToast({ title: '广告暂不可用，请稍后再试', icon: 'none' })
    }
    this.rewardedVideoAd.onClose(this.handleAdClose)
    this.rewardedVideoAd.onError(this.handleAdError)
  },

  async onWatchCheckInAd() {
    // 入口已在 WXML 隐藏，这里再兜一层，防止旧版本缓存触发空头广告
    if (!isAdGateEnabled()) return
    if (!requireLogin('登录后才能领取签到翻倍奖励')) return
    if (!this.data.todayChecked) {
      wx.showToast({ title: '请先完成今日签到', icon: 'none' })
      return
    }
    if (this.data.todayBonusClaimed) {
      wx.showToast({ title: '今日翻倍奖励已领取', icon: 'none' })
      return
    }
    this.playAdFor(() => this.claimCheckInBonus())
  },

  async claimCheckInBonus() {
    try {
      wx.showLoading({ title: '领取奖励' })
      const res = await wx.cloud.callFunction({
        name: 'checkIn',
        data: { action: 'claimAdBonus' }
      })
      const result = res.result || {}
      if (!result.success) {
        if (result.alreadyClaimed) {
          this.setData({ todayBonusClaimed: true })
        }
        wx.showToast({ title: result.msg || '奖励领取失败', icon: 'none' })
        return
      }

      this.setData({
        points: result.points,
        todayBonusClaimed: true
      })
      app.globalData.points = result.points
      wx.showModal({
        title: `抽中${result.multiplier}倍积分`,
        content: `额外获得${result.bonusPoints}积分，今日签到共获得${result.totalAwardPoints}积分。`,
        showCancel: false,
        confirmText: '收下积分'
      })
    } catch (err) {
      console.error('领取签到翻倍奖励失败:', err)
      wx.showToast({ title: '奖励领取失败，请重试', icon: 'none' })
    } finally {
      wx.hideLoading()
    }
  },

  onGoLogin() {
    wx.navigateTo({ url: '/pages/login/login' })
  },

  // 头像 https 链接加载失败时回退本地占位图，避免裂图
  onAvatarError() {
    if (this.data.userInfo && this.data.userInfo.avatarUrl) {
      this.setData({ 'userInfo.avatarUrl': '/images/icons/user.png' })
    }
  },

  // 月历上点某个「补」格子：先看日期是否可补，再看广告补签
  onMakeUpCheckIn(e) {
    const date = (e && e.currentTarget && e.currentTarget.dataset.date) || ''
    if (!requireLogin('登录后才能补签')) return
    if (!date) return // 点占位格/已签格/今天/未来格，无动作
    // 只允许补签「漏签且可补」的格子，防止重复点击已签日期
    const cell = (this.data.calendar?.cells || []).find(c => c.date === date)
    if (!cell || cell.state !== 'makeup') return
    if (this.data.makeUpUsed >= this.data.makeUpLimit) {
      wx.showToast({ title: `本月补签次数已用完（每月${this.data.makeUpLimit}次）`, icon: 'none' })
      return
    }
    // 未开流量主时补签直接可用（本来也无广告可看），不给用户看开发态提示
    if (!isAdGateEnabled()) {
      this.claimMakeUp(date)
      return
    }
    this.playAdFor(() => this.claimMakeUp(date))
  },

  async claimMakeUp(date) {
    try {
      wx.showLoading({ title: '补签中' })
      const res = await wx.cloud.callFunction({
        name: 'checkIn',
        data: { action: 'makeUpCheckIn', date }
      })
      const result = res.result || {}
      if (!result.success) {
        wx.showToast({ title: result.msg || '补签失败', icon: 'none' })
        return
      }
      this.setData({
        points: result.points,
        makeUpUsed: result.makeUpUsed != null ? result.makeUpUsed : this.data.makeUpUsed + 1
      })
      app.globalData.points = result.points
      // 补签不计入连续，直接用本地数据重建日历，避免整页重载丢滚动位置
      this.rebuildCalendarAfterMakeUp(date)
      wx.showModal({
        title: '补签成功',
        content: `已补签 ${result.madeUpDate}，获得 ${result.addPoints} 积分（补签不计入连续签到）。`,
        showCancel: false,
        confirmText: '好的'
      })
    } catch (err) {
      console.error('补签失败:', err)
      wx.showToast({ title: '补签失败，请重试', icon: 'none' })
    } finally {
      wx.hideLoading()
    }
  },

  // 把刚补签的日期并入已签集合，重建月历（不重新拉接口，保留滚动位置）
  rebuildCalendarAfterMakeUp(date) {
    const calendar = this.data.calendar
    if (!calendar) return
    const signed = (calendar.cells || [])
      .filter(c => c.state === 'signed' || c.state === 'today-signed')
      .map(c => c.date)
    if (signed.indexOf(date) < 0) signed.push(date)
    this.setData({
      calendar: buildMonthCalendar(this.data.todayStr, signed, {
        makeUpUsed: this.data.makeUpUsed,
        makeUpLimit: this.data.makeUpLimit
      })
    })
  },

  onGoDetail(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}` })
  },

  onRetry() {
    this.loadUserData()
  },

  onLogout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后不会删除云端收藏和积分记录。',
      success: ({ confirm }) => {
        if (!confirm) return
        wx.removeStorageSync('userInfo')
        app.globalData.userInfo = null
        app.globalData.isLogin = false
        app.globalData.openid = ''
        app.globalData.points = 0
        this.profileLoaded = false
        this.lastScrollTop = 0
        this.savedScrollTop = 0
        this.onShow()
      }
    })
  }
}))
