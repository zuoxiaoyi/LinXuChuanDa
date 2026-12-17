import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')

const contentPage = read('../src/pages/ContentPage.vue')
const recommendationsPage = read('../src/pages/RecommendationsPage.vue')
const adminLayout = read('../src/layout/AdminLayout.vue')
const adminApi = read('../../cloudfunctions/adminApi/index.js')
const autoGen = read('../../cloudfunctions/recommendationAutoGen/index.js')
const { buildAutoFill } = require('../../cloudfunctions/adminApi/recommendation-rules.js')

test('内容配置：英文 key / 状态 / 语言标记改为中文', () => {
  assert.match(contentPage, /const keyLabels/)
  assert.match(contentPage, /const statusLabels/)
  assert.match(contentPage, /const localeLabels/)
  assert.doesNotMatch(contentPage, /\{\{\s*item\.key\s*\}\}/)
  assert.doesNotMatch(contentPage, /\{\{\s*item\.status\s*\}\}/)
  assert.match(contentPage, /keyLabels\[item\.key\]/)
  assert.match(contentPage, /statusLabels\[item\.status\]/)
  assert.match(contentPage, /localeLabels\[item\.locale\]/)
})

test('内容配置：嵌套 data 不能覆盖顶层字段，重复记录按 key 折叠', () => {
  // 顶层字段必须后展开，否则旧 data 会反过来盖住编辑后的新内容
  assert.match(contentPage, /\.\.\.data,\s*\.\.\.row/s)
  assert.match(contentPage, /function dedupe/)
  assert.match(contentPage, /duplicateCount/)
  assert.match(contentPage, /group\.sort/)
  assert.match(contentPage, /已折叠/, '重复记录要有可见提示')
  assert.match(contentPage, /小程序「协议」页会优先展示后台版本/)
})

test('后台页面小标题、顶栏、角色均为中文', () => {
  const pageDir = new URL('../src/pages/', import.meta.url)
  for (const file of readdirSync(pageDir).filter(name => name.endsWith('.vue'))) {
    const source = readFileSync(new URL(file, pageDir), 'utf8')
    const match = source.match(/eyebrow="([^"]*)"/)
    if (match) {
      assert.doesNotMatch(
        match[1],
        /[A-Za-z]/,
        `${file} 的 eyebrow 仍含英文：${match[1]}`
      )
    }
  }
  assert.doesNotMatch(adminLayout, /LINXU \/ OPERATIONS/)
  assert.match(adminLayout, /灵序穿搭 · 运营控制台/)
  assert.match(adminLayout, /roleLabels\[auth\.admin/)
})

test('穿搭详情：枚举值中文、创建/更新时间两列', () => {
  assert.match(recommendationsPage, /generationModeLabels/)
  assert.match(recommendationsPage, /statusLabels\[row\.status\]/)
  assert.match(recommendationsPage, /label="创建时间"/)
  assert.match(recommendationsPage, /label="更新时间"/)
  assert.match(recommendationsPage, /formatDateTime\(row\.createdAt\)/)
  assert.match(recommendationsPage, /formatDateTime\(row\.updatedAt\)/)
  assert.doesNotMatch(recommendationsPage, /\{\{\s*row\.generationMode\s*\}\}/)
  assert.doesNotMatch(recommendationsPage, /\{\{\s*row\.status\s*\}\}/)
})

test('穿搭详情：查看/调整可点击并支持自动挑选与保存', () => {
  assert.match(recommendationsPage, /@click="openDetail\(row\)"/)
  assert.match(recommendationsPage, /<el-drawer/)
  assert.match(recommendationsPage, /'recommendations\.autoFill'/)
  assert.match(recommendationsPage, /'recommendations\.save'/)
  assert.match(recommendationsPage, /按今日宜穿色自动挑选/)
  assert.match(recommendationsPage, /保存并发布/)
})

test('穿搭详情：批量生成可回填空草稿，且不覆盖已发布/人工调整记录', () => {
  assert.match(recommendationsPage, /overwriteDraft/)
  assert.match(recommendationsPage, /回填已有草稿/)
  assert.match(adminApi, /payload\.overwriteDraft === true/)
  assert.match(adminApi, /existing\.status !== 'published'/)
  assert.match(adminApi, /existing\.manualOverride !== true/)
})

test('穿搭详情：可刷新已发布快照，让新上传素材被重新匹配（人工调整不动）', () => {
  // 前端：勾选框 + 传参
  assert.match(recommendationsPage, /refreshPublished/)
  assert.match(recommendationsPage, /刷新已发布/)
  // 云函数：解析开关、只刷已发布且未人工调整、保持 published 并刷新 publishAt
  assert.match(adminApi, /payload\.refreshPublished === true/)
  assert.match(adminApi, /existing\.status === 'published'/)
  assert.match(adminApi, /patch\.status = 'published'/)
  assert.match(adminApi, /patch\.publishAt = db\.serverDate\(\)/)
  // 人工调整记录始终跳过
  assert.match(adminApi, /existing\.manualOverride !== true/)
})

test('穿搭详情：查看弹窗三个素材选择不再折叠，选中项全部平铺展示', () => {
  assert.doesNotMatch(recommendationsPage, /collapse-tags/)
  assert.match(recommendationsPage, /class="material-select"/)
  assert.match(recommendationsPage, /row-gap:\s*4px/)
})

test('穿搭详情：批量发布走多选与独立接口，失败明细可见', () => {
  assert.match(recommendationsPage, /type="selection"/)
  assert.match(recommendationsPage, /@selection-change="onSelectionChange"/)
  assert.match(recommendationsPage, /'recommendations\.batchPublish'/)
  assert.match(recommendationsPage, /批量发布确认/)
  assert.match(recommendationsPage, /publishResult\.details/)
  assert.match(recommendationsPage, /center:\s*true/)
})

test('adminApi：批量发布与自动生成动作均已注册且有 __timer__ 保护', () => {
  assert.match(adminApi, /'recommendations\.batchPublish':\s*'recommendations\.publish'/)
  assert.match(adminApi, /'recommendations\.autoFill':\s*'recommendations\.write'/)
  assert.match(adminApi, /async function batchPublishRecommendations/)
  assert.match(adminApi, /function missingPublishFields/)
  assert.match(adminApi, /async function autoGenerateMonthRecommendations/)
  assert.match(adminApi, /action === 'recommendations\.autoGenerateMonth'/)
  assert.match(adminApi, /action === 'recommendations\.batchPublish'/)
  assert.match(adminApi, /action === 'recommendations\.autoFill'/)
  // 定时任务分支必须排在管理员鉴权之前，且带来源校验
  const timerBranch = adminApi.indexOf("action === 'recommendations.autoGenerateMonth'")
  assert.ok(timerBranch > -1 && timerBranch < adminApi.indexOf('const uid = resolveUid'))
  assert.match(adminApi, /event\.__timer__ !== true/)
})

test('adminApi：生成改为批量查重并自动填充可发布内容', () => {
  assert.match(adminApi, /async function loadAutoFillContext/)
  assert.match(adminApi, /date: command\.in\(dates\)/)
  assert.match(adminApi, /buildAutoFill\(\{/)
  assert.match(adminApi, /const unfilled = \[\.\.\.drafts, \.\.\.updates\.map/)
  assert.match(adminApi, /doc\.bestOutfits\.length < 3/)
  assert.match(adminApi, /payload\.overwriteDraft === true/)
  assert.match(adminApi, /existing\.manualOverride !== true/)
  // 不再写空壳
  assert.doesNotMatch(adminApi, /bestOutfits: \[\],\s*secondaryOutfits: \[\],\s*accessoryIds: \[\]/s)
})

test('recommendationAutoGen：沿用月末判断范式调用每日建议生成', () => {
  assert.match(autoGen, /function parsePlanDate/)
  assert.match(autoGen, /triggerTime/)
  assert.match(autoGen, /isMonthEnd/)
  assert.match(autoGen, /not-month-end/)
  assert.match(autoGen, /recommendations\.autoGenerateMonth/)
  assert.match(autoGen, /__timer__:\s*true/)
  assert.match(autoGen, /generatedMonth/)
})

test('自动挑选规则：首选色优先、两组不重复、配饰最多取 3 个', () => {
  const nameByCode = {
    white: '白', silver: '银', gray: '灰',
    black: '黑', blue: '蓝', red: '红', commute: '通勤'
  }
  const colorAdvice = {
    primary: { element: '金', colors: ['白', '银', '灰'] },
    secondary: { element: '水', colors: ['黑', '蓝'] },
    avoid: { element: '火', colors: ['红', '紫'] }
  }
  const outfits = [
    { _id: 'o1', primaryColorCodes: ['white'], sceneCodes: ['commute'], priority: 1 },
    { _id: 'o2', primaryColorCodes: ['black'], priority: 1 },
    { _id: 'o3', primaryColorCodes: ['red'], priority: 1 },
    { _id: 'o4', primaryColorCodes: ['silver'], priority: 1 },
    { _id: 'o5', primaryColorCodes: ['gray'], priority: 1 },
    { _id: 'o6', primaryColorCodes: ['blue'], priority: 1 }
  ]
  const accessories = [{ _id: 'a1', primaryColorCodes: ['white'], priority: 1 }]

  const fill = buildAutoFill({ colorAdvice, outfits, accessories, nameByCode })
  assert.equal(fill.bestOutfits.length, 3)
  assert.equal(fill.secondaryOutfits.length, 3)
  assert.deepEqual(fill.accessoryIds, ['a1'])
  assert.deepEqual(
    fill.bestOutfits.map(item => item.outfitId).sort(),
    ['o1', 'o4', 'o5']
  )
  assert.equal(fill.bestOutfits[0].scene, '通勤')
  const all = [...fill.bestOutfits, ...fill.secondaryOutfits].map(item => item.outfitId)
  assert.equal(new Set(all).size, 6, '最佳与次佳不能重复')
})

test('自动挑选规则：次佳组只认辅助宜穿色，主色素材不得挤进次佳', () => {
  // 复刻 2026-11-13 线上回归：主色（红/紫/橙）素材共 4 套 > 最佳 3 套，
  // 第 4 套红曾带着 +200 挤进次佳，详情页「绿/青」栏下出现红色素材
  const nameByCode = {
    red: '红', purple: '紫', orange: '橙', green: '绿', cyan: '青',
    yellow: '黄', brown: '棕', coffee: '咖', commute: '通勤'
  }
  const colorAdvice = {
    primary: { colors: ['红', '紫', '橙'] },
    secondary: { colors: ['绿', '青'] },
    avoid: { colors: ['黄', '棕', '咖'] }
  }
  const withScene = (_id, code) => ({ _id, primaryColorCodes: [code], sceneCodes: ['commute'] })
  const outfits = [
    withScene('o-orange', 'orange'),
    withScene('o-red1', 'red'),
    withScene('o-purple', 'purple'),
    withScene('o-red2', 'red'),
    withScene('g1', 'green'),
    withScene('g2', 'green'),
    withScene('g3', 'green'),
    withScene('o-brown', 'brown')
  ]
  const fill = buildAutoFill({ colorAdvice, outfits, accessories: [], nameByCode })
  const secondIds = fill.secondaryOutfits.map(item => item.outfitId)
  assert.deepEqual(secondIds, ['g1', 'g2', 'g3'], '次佳必须全部命中绿/青')
  assert.ok(!secondIds.some(id => id.startsWith('o-red')), '红素材不能出现在次佳')
  assert.equal(fill.bestOutfits.length + fill.secondaryOutfits.length, 6)
  assert.equal(new Set([...fill.bestOutfits, ...fill.secondaryOutfits].map(i => i.outfitId)).size, 6)
})

test('自动挑选规则：次佳素材不足时按 目标色 → 中性 → 忌穿色 顺序兜底', () => {
  const nameByCode = { red: '红', green: '绿', blue: '蓝', brown: '棕', commute: '通勤' }
  const colorAdvice = {
    primary: { colors: ['红'] },
    secondary: { colors: ['绿'] },
    avoid: { colors: ['棕'] }
  }
  const withScene = (_id, code) => ({ _id, primaryColorCodes: [code], sceneCodes: ['commute'] })
  const outfits = [
    withScene('best-r1', 'red'), withScene('best-r2', 'red'), withScene('best-r3', 'red'),
    withScene('avoid-brown', 'brown'), withScene('neutral-blue', 'blue'),
    withScene('target-green', 'green')
  ]
  const fill = buildAutoFill({ colorAdvice, outfits, accessories: [], nameByCode })
  assert.deepEqual(
    fill.secondaryOutfits.map(item => item.outfitId),
    ['target-green', 'neutral-blue', 'avoid-brown']
  )
})

test('自动挑选规则：配饰按详情页三列给满 3 个，素材不足时如实少给', () => {
  const fill = buildAutoFill({
    colorAdvice: { primary: { colors: ['白'] }, secondary: { colors: [] }, avoid: { colors: [] } },
    outfits: [],
    accessories: ['a1', 'a2', 'a3', 'a4'].map(_id => ({
      _id, primaryColorCodes: ['white'], priority: 1
    })),
    nameByCode: { white: '白' }
  })
  assert.equal(fill.accessoryIds.length, 3)
  assert.equal(new Set(fill.accessoryIds).size, 3)
})

test('自动挑选规则：素材不足时如实返回，不伪造条目', () => {
  const fill = buildAutoFill({
    colorAdvice: { primary: { colors: ['白'] }, secondary: { colors: [] }, avoid: { colors: [] } },
    outfits: [{ _id: 'only', primaryColorCodes: ['white'] }],
    accessories: [],
    nameByCode: { white: '白' }
  })
  assert.equal(fill.bestOutfits.length, 1)
  assert.equal(fill.secondaryOutfits.length, 0)
  assert.deepEqual(fill.accessoryIds, [])
})

test('穿搭详情：表格撑满容器（弹性列），不再只占半屏', () => {
  assert.match(recommendationsPage, /<el-table[^>]*width="100%"/s)
  assert.match(recommendationsPage, /label="日期" min-width="120"/)
  assert.match(recommendationsPage, /label="创建时间" min-width="170"/)
  assert.match(recommendationsPage, /label="操作" width="170" fixed="right"/)
})

test('穿搭详情：日期范围筛选透传且与状态筛选共用同一入口', () => {
  assert.match(recommendationsPage, /v-model="query\.range"/)
  assert.match(recommendationsPage, /type="daterange"/)
  assert.match(recommendationsPage, /@change="onFilterChange"/)
  assert.match(recommendationsPage, /startDate: query\.range\?\.\[0\]/)
  assert.match(recommendationsPage, /endDate: query\.range\?\.\[1\]/)
  assert.match(recommendationsPage, /function onFilterChange\(\)[\s\S]*query\.page = 1/)
  assert.match(recommendationsPage, /v-model:page-size="query\.pageSize"/)
  assert.match(recommendationsPage, /:page-sizes="\[20, 50, 100\]"/)
  // 云端必须校验日期格式后才拼 command，不能直接透传任意对象
  assert.match(adminApi, /const datePattern =/)
  assert.match(adminApi, /safeString\(payload\.startDate \|\| '', 10\)/)
  assert.match(adminApi, /where\.date = command\.gte\(startDate\)\.and\(command\.lte\(endDate\)\)/)
})

test('穿搭详情：页面明确说明发布后控制哪些数据', () => {
  assert.match(recommendationsPage, /title="发布后控制哪些页面"/)
  assert.match(recommendationsPage, /按日期配置小程序「穿搭详情」页展示的最佳 \/ 次佳 6 套穿搭与幸运配饰/)
  assert.match(recommendationsPage, /宜穿色与干支来自「日历与颜色」/)
  assert.match(recommendationsPage, /「我的」页简介来自「内容配置」/)
  assert.match(recommendationsPage, /建议 3 个，对应详情页三列/)
  assert.match(recommendationsPage, /:multiple-limit="3"/)
})

test('穿搭详情：顶部描述标注月末 23:59:59 自动生成次月草稿', () => {
  assert.match(recommendationsPage, /description="[^"]*每月最后一天 23:59:59 自动生成次月整月草稿/)
  assert.match(recommendationsPage, /description="[^"]*人工调整过的日期不覆盖/)
})

test('内容配置：说明文案同步简介已接入「我的」页', () => {
  assert.match(contentPage, /「我的」页简介同步更新/)
  assert.match(contentPage, /「分享文案」目前仅供后台留存/)
})

test('菜单更名：面向运营统一叫「穿搭详情」，内部 action / 集合名保持不变', () => {
  assert.match(adminLayout, /path: '\/recommendations', label: '穿搭详情'/)
  assert.doesNotMatch(adminLayout, /label: '每日建议'/)
  assert.match(recommendationsPage, /title="穿搭详情"/)
  assert.match(recommendationsPage, /eyebrow="详情页配置"/)
  assert.doesNotMatch(recommendationsPage, /每日建议/)

  const dashboard = read('../src/pages/DashboardPage.vue')
  const login = read('../src/pages/LoginPage.vue')
  const readme = read('../README.md')
  assert.match(dashboard, /穿搭详情发布状态/)
  assert.match(dashboard, /进入穿搭详情配置/)
  assert.match(login, /穿搭详情配置/)
  assert.match(readme, /穿搭详情（按日期的每日穿搭配置）/)

  // 只改展示名：路由、action、集合、云函数都沿用 recommendations / dailyRecommendations，
  // 数据不需要迁移，历史发布记录与月末定时触发器不受影响。
  assert.match(recommendationsPage, /'recommendations\.list'/)
  assert.match(adminApi, /db\.collection\('dailyRecommendations'\)/)
  assert.match(adminApi, /请先选择要发布的穿搭详情/)
  assert.match(autoGen, /recommendations\.autoGenerateMonth/)
})
