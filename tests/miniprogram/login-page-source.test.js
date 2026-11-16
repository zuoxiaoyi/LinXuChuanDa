const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const loginDir = path.resolve(__dirname, '../../pages/login')

test('登录页使用原型背景、微信登录按钮和保留的返回入口', () => {
  const wxml = fs.readFileSync(path.join(loginDir, 'login.wxml'), 'utf8')

  assert.match(wxml, /navigation-bar/)
  assert.match(wxml, /\/images\/common\/bg\.png/)
  assert.match(wxml, /\/images\/common\/title\.png/)
  assert.match(wxml, /bindtap="onLogin"/)
  assert.match(wxml, /微信授权一键登录/)
  assert.match(wxml, /bindtap="onSkip"/)
  assert.match(wxml, /暂不登录，返回首页/)
})

test('登录操作区适配底部安全区', () => {
  const wxss = fs.readFileSync(path.join(loginDir, 'login.wxss'), 'utf8')

  assert.match(wxss, /\.login-action-panel/)
  assert.match(wxss, /safe-area-inset-bottom/)
})

// 微信审核红线：协议必须由用户主动勾选同意，不得默认强制同意。
// 1.3.0 曾因「登录即表示同意」被驳回，此组断言固化整改，防止回退。
test('协议需用户主动勾选，默认未勾选且未勾选禁止登录', () => {
  const wxml = fs.readFileSync(path.join(loginDir, 'login.wxml'), 'utf8')
  const js = fs.readFileSync(path.join(loginDir, 'login.js'), 'utf8')

  // 不得出现「登录即表示同意」等默认同意表述
  assert.doesNotMatch(wxml, /登录即表示同意|登录即视为同意|默认同意/)
  // 文案改为主动勾选
  assert.match(wxml, /我已阅读并同意/)
  // 勾选框存在且绑定切换方法
  assert.match(wxml, /agreement-checkbox/)
  assert.match(wxml, /bindtap="onToggleAgreement"/)
  assert.match(wxml, /aria-checked/)
  // 协议链接仍可点开阅读
  assert.match(wxml, /data-type="user_agreement"[^>]*catchtap="onOpenLegal"/)
  assert.match(wxml, /data-type="privacy"[^>]*catchtap="onOpenLegal"/)
  // 登录按钮在未勾选时禁用
  assert.match(wxml, /disabled="\{\{!canLogin \|\| loading \|\| !agreementChecked\}\}"/)

  // JS：默认未勾选
  assert.match(js, /agreementChecked:\s*false/)
  // 有切换方法
  assert.match(js, /onToggleAgreement\(\)/)
  // onLogin 有二次校验拦截
  assert.match(js, /if\s*\(!this\.data\.agreementChecked\)/)
})
