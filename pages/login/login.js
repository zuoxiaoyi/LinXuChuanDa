const app = getApp()
const { normalizeRedirect } = require('../../utils/login-route')
const { normalizeAvatar } = require('../../utils/avatar')
const { withShare } = require('../../utils/share')

// 云环境 ID（与 app.js 保持一致）。极端情况下 onLaunch 的 cloud.init 尚未就绪时用于兜底初始化。
const CLOUD_ENV = 'cloudbase-d7gr1giub2c847b49'

Page(withShare({
  data: {
    canLogin: true,
    loading: false,
    error: '',
    redirectUrl: '',
    // 协议同意：默认未勾选，必须用户主动勾选后才能登录（微信审核红线：不得默认强制同意）
    agreementChecked: false,
    // 头像昵称填写能力（选填，替代已废弃的 wx.getUserProfile）
    avatarUrl: '',
    nickName: ''
  },

  onLoad(options = {}) {
    this._pageActive = true
    const redirectUrl = normalizeRedirect(options.redirect)
    this.setData({ redirectUrl })

    if (app.globalData.isLogin && app.globalData.userInfo) {
      this.completeLoginNavigation()
    }
  },

  onUnload() {
    this._pageActive = false
  },

  // 选择头像：WebView 下 open-type="chooseAvatar" 弹出微信头像选择器，
  // 用户选择后通过 bind:chooseavatar 事件回传头像临时路径（e.detail.avatarUrl）
  onChooseAvatar(e) {
    const { avatarUrl } = e.detail || {}
    if (avatarUrl) this.setData({ avatarUrl })
  },

  // 昵称输入（type="nickname" 触发微信昵称填写能力）
  onNickNameInput(e) {
    this.setData({ nickName: e.detail.value })
  },

  // 主动勾选/取消协议；仅切换勾选态，不触发登录
  onToggleAgreement() {
    this.setData({ agreementChecked: !this.data.agreementChecked })
  },

  async onLogin() {
    if (!this.data.canLogin || this.data.loading) return
    // 二次校验：即便按钮 disabled 被绕过，未勾选协议也不允许登录
    if (!this.data.agreementChecked) {
      wx.showToast({
        title: '请先阅读并同意《用户协议》和《隐私政策》',
        icon: 'none'
      })
      return
    }

    this.setData({ loading: true, canLogin: false, error: '' })

    try {
      // 兜底：极少数情况下 onLaunch 的 cloud.init 尚未完成，这里确保云环境已就绪
      if (!wx.cloud || !wx.cloud.customEnv) {
        try { wx.cloud.init({ env: CLOUD_ENV, traceUser: true }) } catch (e) {}
      }

      // 静默登录：只换取 openid 与积分，不再调用已废弃的 wx.getUserProfile
      const loginRes = await this.callLoginWithRetry({})
      const result = loginRes.result || {}
      if (!result.success || !result.userInfo) {
        // 登录态失效（安卓偶发会话过期）：清掉本地残留并引导重进，等价于手动删除小程序重扫
        if (result.code === 'NO_OPENID') {
          this.handleStaleSession(result.message)
          return
        }
        throw new Error(result.message || '登录服务返回异常')
      }

      const userInfo = {
        ...result.userInfo,
        nickName: result.userInfo.nickName || '灵序用户',
        avatarUrl: result.userInfo.avatarUrl || ''
      }

      app.globalData.userInfo = userInfo
      app.globalData.isLogin = true
      app.globalData.openid = result.openid
      app.globalData.points = Number(result.points) || 0
      wx.setStorageSync('userInfo', userInfo)
      wx.showToast({ title: '登录成功', icon: 'success' })

      // 若用户填写了头像/昵称，则同步到云端（失败不影响登录主流程，但需提示）
      try {
        if (this.data.avatarUrl || this.data.nickName) {
          await this.saveProfile()
        }
      } catch (profileErr) {
        console.error('资料保存失败（不影响登录）:', profileErr)
        wx.showToast({ title: '资料同步失败，可稍后重试', icon: 'none' })
      }

      this.completeLoginNavigation()
    } catch (err) {
      const errMessage = err?.errMsg || err?.message || ''
      const isCancel = /cancel|deny/i.test(errMessage)

      if (!isCancel && this._pageActive) {
        console.error('登录失败:', err)
        this.setData({ error: '登录失败，请检查网络后重试' })
        wx.showToast({ title: '登录失败，请重试', icon: 'none' })
      }
    } finally {
      if (this._pageActive) {
        this.setData({ loading: false, canLogin: true })
      }
    }
  },

  // 带重试的云函数登录调用：应对安卓上云函数冷启动/瞬时网络抖动造成的偶发失败
  // （一次失败后用户重扫往往就好，这里自动重试一次，多数情况自愈）。
  async callLoginWithRetry(data, retries = 1) {
    let lastErr = null
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await wx.cloud.callFunction({ name: 'login', data })
        // 云端明确返回了结果对象就视为成功通信，由调用方判断 success
        if (res && res.result) return res
        lastErr = new Error('云端返回空响应')
      } catch (callErr) {
        lastErr = callErr
        console.warn(`[login] 调用失败(第 ${attempt + 1} 次):`, callErr)
      }
    }
    throw lastErr
  },

  // 登录态失效（NO_OPENID）：清掉本地残留并引导用户退出重进，
  // 等价于手动"删除小程序重新扫码进入"，避免用户卡在失败态。
  handleStaleSession(message) {
    try { wx.removeStorageSync('userInfo') } catch (e) {}
    app.globalData.userInfo = null
    app.globalData.isLogin = false
    app.globalData.openid = ''
    if (!this._pageActive) return
    this.setData({ loading: false, canLogin: true, error: '' })
    wx.showModal({
      title: '登录态失效',
      content: (message || '登录态已失效') + '，请退出小程序后重新进入，即可恢复正常登录。',
      showCancel: false,
      confirmText: '我知道了'
    })
  },

  /**
   * 规范化头像地址（委托 utils/avatar.normalizeAvatar）。
   * 关键修复：chooseAvatar 真机返回 http://tmp/ 临时路径，旧逻辑被 https?:// 正则
   * 当成远程地址原样存库，会话结束后失效导致头像变占位图。新版会强制把临时路径
   * 上传到云存储得到持久 fileID。
   */
  // 将填写的头像/昵称上传并写入用户资料
  async saveProfile() {
    let avatarUrl = this.data.avatarUrl
    const nickName = (this.data.nickName || '').trim()

    // 既没填昵称也没选头像：无需上报
    if (!nickName && !avatarUrl) return

    // 规范化头像地址：临时路径（http://tmp/、wxfile://）上传云存储得到持久 fileID；
    // 已存云/远程 https/默认头像分别处理
    if (avatarUrl) {
      avatarUrl = await normalizeAvatar(avatarUrl, app.globalData.openid)
    }

    const updateData = {}
    if (nickName) updateData.nickName = nickName
    if (avatarUrl) updateData.avatarUrl = avatarUrl
    if (!Object.keys(updateData).length) return

    let res
    try {
      res = await this.callLoginWithRetry(updateData)
    } catch (callErr) {
      console.error('头像/昵称上报云端失败:', callErr)
      throw new Error('头像同步到云端失败')
    }
    if (res.result?.success && res.result.userInfo) {
      const merged = { ...app.globalData.userInfo, ...res.result.userInfo }
      app.globalData.userInfo = merged
      wx.setStorageSync('userInfo', merged)
    } else {
      console.error('头像/昵称上报返回异常:', res && res.result)
      throw new Error((res && res.result && res.result.message) || '头像同步到云端失败')
    }
  },

  onSkip() {
    wx.reLaunch({ url: '/pages/index/index' })
  },

  onOpenLegal(event) {
    const type = event.currentTarget.dataset.type
    if (!type) return
    wx.navigateTo({ url: `/pages/legal/legal?type=${type}` })
  },

  completeLoginNavigation() {
    if (this.data.redirectUrl) {
      wx.redirectTo({
        url: this.data.redirectUrl,
        fail: () => wx.reLaunch({ url: '/pages/index/index' })
      })
      return
    }
    this.navigateBack()
  },

  navigateBack() {
    const pages = getCurrentPages()
    if (pages.length > 1) {
      wx.navigateBack()
      return
    }
    wx.reLaunch({ url: '/pages/index/index' })
  }
}))
