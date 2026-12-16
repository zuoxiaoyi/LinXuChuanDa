const cloudbase = require('@cloudbase/node-sdk')
const {
  buildCalendarRecommendation,
  buildDateRange
} = require('./calendar-rules')
const { insertCalendarRecommendation } = require('./calendar-insert')
const { DEFAULT_DICTIONARIES } = require('./tag-defaults')
const {
  normalizeAccessory,
  normalizeOutfit,
  validatePublishMaterial,
  dictionaryMap,
  uniqueCodes
} = require('./material-rules')
const { buildAutoFill } = require('./recommendation-rules')

const app = cloudbase.init({
  env: cloudbase.SYMBOL_CURRENT_ENV
})

const db = app.database()
const command = db.command

const ROLE_PERMISSIONS = {
  super_admin: ['*'],
  editor: [
    'dashboard.read',
    'outfits.read',
    'outfits.write',
    'outfits.publish',
    'accessories.read',
    'accessories.write',
    'accessories.publish',
    'recommendations.read',
    'recommendations.write',
    'recommendations.publish',
    'content.read',
    'content.write',
    'content.publish',
    'configs.read',
    'configs.write'
  ],
  operator: [
    'dashboard.read',
    'outfits.read',
    'accessories.read',
    'recommendations.read',
    'content.read',
    'users.read',
    'points.adjust',
    'configs.read',
    'configs.write'
  ],
  viewer: [
    'dashboard.read',
    'outfits.read',
    'accessories.read',
    'recommendations.read',
    'content.read',
    'users.read',
    'configs.read'
  ]
}

const ACTION_PERMISSIONS = {
  'auth.me': null,
  'dashboard.summary': 'dashboard.read',
  'outfits.list': 'outfits.read',
  'outfits.get': 'outfits.read',
  'outfits.save': 'outfits.write',
  'outfits.botUpload': 'outfits.write',
  'outfits.setStatus': 'outfits.publish',
  'outfits.remove': 'outfits.write',
  'accessories.list': 'accessories.read',
  'accessories.get': 'accessories.read',
  'accessories.save': 'accessories.write',
  'accessories.setStatus': 'accessories.publish',
  'accessories.remove': 'accessories.write',
  'recommendations.list': 'recommendations.read',
  'recommendations.get': 'recommendations.read',
  'recommendations.generate': 'recommendations.write',
  'recommendations.autoFill': 'recommendations.write',
  'recommendations.save': 'recommendations.write',
  'recommendations.publish': 'recommendations.publish',
  'recommendations.batchPublish': 'recommendations.publish',
  'recommendations.unpublish': 'recommendations.publish',
  'calendarRecommendations.list': 'recommendations.read',
  'calendarRecommendations.get': 'recommendations.read',
  'calendarRecommendations.generate': 'recommendations.write',
  'calendarRecommendations.publicRange': null,
  'dictionaries.list': 'configs.read',
  'dictionaries.save': 'configs.write',
  'dictionaries.setStatus': 'configs.write',
  'dictionaries.seedDefaults': 'configs.write',
  'content.list': 'content.read',
  'content.get': 'content.read',
  'content.publicGet': null,
  'content.save': 'content.write',
  'content.publish': 'content.publish',
  'users.list': 'users.read',
  'users.get': 'users.read',
  'users.pointLedger': 'users.read',
  'points.adjust': 'points.adjust',
  'configs.get': 'configs.read',
  'configs.save': 'configs.write',
  'audit.list': 'audit.read'
}

const COLLECTION_MAP = {
  outfits: 'outfits',
  accessories: 'accessories',
  recommendations: 'dailyRecommendations',
  calendarRecommendations: 'dailyCalendarRecommendations',
  dictionaries: 'tagDictionaries',
  content: 'contentConfigs'
}

const ELEMENT_NAME_BY_CODE = {
  wood: '木',
  fire: '火',
  earth: '土',
  metal: '金',
  water: '水'
}

class ApiError extends Error {
  constructor(code, message, details) {
    super(message)
    this.code = code
    this.details = details
  }
}

function success(data, requestId) {
  return { success: true, data, requestId }
}

function failure(error, requestId) {
  if (error instanceof ApiError) {
    return {
      success: false,
      code: error.code,
      message: error.message,
      details: error.details,
      requestId
    }
  }
  console.error('adminApi error:', error)
  return {
    success: false,
    code: 'INTERNAL_ERROR',
    message: '服务端处理失败',
    requestId
  }
}

function requiredString(value, field, maxLength = 200) {
  const text = String(value || '').trim()
  if (!text) throw new ApiError('VALIDATION_ERROR', `${field}不能为空`)
  if (text.length > maxLength) {
    throw new ApiError('VALIDATION_ERROR', `${field}不能超过${maxLength}个字符`)
  }
  return text
}

function safeString(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength)
}

function safeArray(value, maxLength = 30) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(item => safeString(item, 40)).filter(Boolean))]
    .slice(0, maxLength)
}

function safeNumber(value, fallback = 0, min = -100000, max = 100000) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function firstDocument(result) {
  if (Array.isArray(result?.data)) return result.data[0] || null
  return result?.data || null
}

// 身份解析：仅信任两条"由平台签名、调用者无法伪造"的来源：
//   路径①：Web SDK 在「已登录会话」下调 callFunction 时，平台注入的 event.userInfo.uid
//   路径②：node-sdk 的 app.auth().getUserInfo() —— 解析平台签名的调用者上下文，返回真实调用者 uid
// 机器凭证（serviceKey，路径③）由 exports.main 单独短路放行。
// 明确不认的危险来源（客户端可伪造）：旧 node-sdk auth 直取 / TCB_UUID 环境变量 / event.uid 直传。
// 两条合法来源都缺失时，显式抛 UNAUTHENTICATED，杜绝静默放行。
function resolveUid(event) {
  // 路径①：平台注入的登录用户身份
  const injected = event && event.userInfo && event.userInfo.uid
  if (injected) {
    console.log('resolveUid: from event.userInfo.uid =', injected)
    return injected
  }
  // 路径②：node-sdk 取当前调用者身份（安全：来自平台签名上下文，不可伪造）
  try {
    const info = app.auth().getUserInfo()
    console.log('resolveUid: getUserInfo =', JSON.stringify(info))
    if (info && info.uid) return info.uid
  } catch (e) {
    console.log('resolveUid: getUserInfo failed:', e.message)
  }
  // 未注入有效身份：明确拒绝
  throw new ApiError('UNAUTHENTICATED', '管理员身份未注入（请先在后台登录）')
}

async function getAdmin(uid) {
  if (!uid) throw new ApiError('UNAUTHENTICATED', '管理员未登录')
  let admin
  try {
    // Node SDK 的单文档查询仍以 data 数组返回。
    const result = await db.collection('adminUsers').doc(uid).get()
    admin = firstDocument(result)
    if (!admin) {
      const list = await db.collection('adminUsers').where({ uid }).limit(1).get()
      admin = firstDocument(list)
    }
  } catch (error) {
    console.log('getAdmin: uid not found in adminUsers. uid:', uid)
    throw new ApiError('FORBIDDEN', '当前账号未加入管理员名单')
  }
  if (!admin || admin.status !== 'active') {
    throw new ApiError('FORBIDDEN', '管理员账号不存在或已停用')
  }
  const rolePermissions = ROLE_PERMISSIONS[admin.role] || []
  return {
    uid,
    displayName: admin.displayName || '管理员',
    role: admin.role,
    permissions: [...new Set([...rolePermissions, ...(admin.permissions || [])])]
  }
}

function assertPermission(admin, permission) {
  if (!permission) return
  if (!admin.permissions.includes('*') && !admin.permissions.includes(permission)) {
    throw new ApiError('FORBIDDEN', '当前账号没有执行此操作的权限')
  }
}

async function writeAudit(admin, action, targetType, targetId, summary, requestId) {
  try {
    await db.collection('auditLogs').add({
      operatorUid: admin.uid,
      operatorName: admin.displayName,
      action,
      targetType,
      targetId: targetId || '',
      summary: safeString(summary, 500),
      requestId,
      createdAt: db.serverDate()
    })
  } catch (error) {
    console.error('audit log write failed:', error)
  }
}

function pageArgs(payload) {
  return {
    page: Math.max(1, safeNumber(payload.page, 1, 1, 100000)),
    pageSize: Math.max(1, safeNumber(payload.pageSize, 20, 1, 100))
  }
}

async function listCollection(
  collectionName,
  payload,
  searchField,
  orderField = 'updatedAt'
) {
  const { page, pageSize } = pageArgs(payload)
  const where = { isDeleted: command.neq(true) }
  if (payload.status) where.status = payload.status
  if (payload.userId) where.userId = payload.userId
  if (payload.keyword && searchField) {
    where[searchField] = db.RegExp({
      regexp: safeString(payload.keyword, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      options: 'i'
    })
  }

  // 每日建议 / 日历颜色按 'YYYY-MM-DD' 字符串存日期，字典序可直接比较。
  // 前端日期范围透传 startDate / endDate，严格校验格式后再拼指令，避免任意对象进 command。
  const datePattern = /^\d{4}-\d{2}-\d{2}$/
  const startDate = safeString(payload.startDate || '', 10)
  const endDate = safeString(payload.endDate || '', 10)
  const validStart = datePattern.test(startDate)
  const validEnd = datePattern.test(endDate)
  if (validStart && validEnd && startDate <= endDate) {
    where.date = command.gte(startDate).and(command.lte(endDate))
  } else if (validStart) {
    where.date = command.gte(startDate)
  } else if (validEnd) {
    where.date = command.lte(endDate)
  }

  const collection = db.collection(collectionName).where(where)
  const [dataResult, countResult] = await Promise.all([
    collection
      .orderBy(orderField, 'desc')
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .get(),
    collection.count()
  ])

  return {
    list: dataResult.data,
    page,
    pageSize,
    total: countResult.total
  }
}

async function getDocument(collectionName, id) {
  if (!id) throw new ApiError('VALIDATION_ERROR', '缺少数据ID')
  try {
    const result = await db.collection(collectionName).doc(id).get()
    const document = firstDocument(result)
    if (!document || document.deletedAt) throw new Error('not found')
    return document
  } catch (error) {
    throw new ApiError('NOT_FOUND', '数据不存在或已删除')
  }
}

async function saveDocument(collectionName, input, admin, requestId, sanitizer) {
  const id = input._id || input.id
  const data = sanitizer(input)
  const nowData = {
    ...data,
    updatedAt: db.serverDate(),
    updatedBy: admin.uid,
    isDeleted: false,
    deletedAt: null
  }

  if (!id) {
    const result = await db.collection(collectionName).add({
      ...nowData,
      version: 1,
      createdAt: db.serverDate(),
      createdBy: admin.uid
    })
    await writeAudit(admin, 'create', collectionName, result._id, data.title || data.name, requestId)
    return { _id: result._id, ...data, version: 1 }
  }

  const current = await getDocument(collectionName, id)
  const currentVersion = safeNumber(current?.version, 0, 0)
  const expectedVersion = safeNumber(input.version, currentVersion)
  if (expectedVersion !== currentVersion) {
    throw new ApiError('VERSION_CONFLICT', '数据已被其他管理员修改，请刷新后重试')
  }
  await db.collection(collectionName).doc(id).update({
    ...nowData,
    version: currentVersion + 1
  })
  await writeAudit(admin, 'update', collectionName, id, data.title || data.name, requestId)
  return { _id: id, ...data, version: currentVersion + 1 }
}

function sanitizeOutfit(input) {
  return {
    title: requiredString(input.title, '穿搭名称', 50),
    description: requiredString(input.description, '搭配说明', 500),
    coverUrl: safeString(input.coverUrl, 500),
    images: safeArray(input.images, 12),
    items: Array.isArray(input.items) ? input.items.slice(0, 30) : [],
    sceneTags: safeArray(input.sceneTags),
    colorTags: safeArray(input.colorTags),
    elementTags: safeArray(input.elementTags, 5),
    seasonTags: safeArray(input.seasonTags, 4),
    weatherTags: safeArray(input.weatherTags),
    styleTags: safeArray(input.styleTags),
    primaryColorCodes: safeArray(input.primaryColorCodes, 3),
    accentColorCodes: safeArray(input.accentColorCodes),
    elementCodes: safeArray(input.elementCodes, 5),
    sceneCodes: safeArray(input.sceneCodes),
    seasonCodes: safeArray(input.seasonCodes),
    weatherCodes: safeArray(input.weatherCodes),
    temperatureMin: input.temperatureMin === undefined
      ? undefined
      : safeNumber(input.temperatureMin, 0, -50, 60),
    temperatureMax: input.temperatureMax === undefined
      ? undefined
      : safeNumber(input.temperatureMax, 35, -50, 60),
    waterproof: Boolean(input.waterproof),
    windproof: Boolean(input.windproof),
    breathable: Boolean(input.breathable),
    gender: safeString(input.gender || 'female', 20),
    priority: safeNumber(input.priority, 0, -100, 100),
    inventoryStatus: safeString(input.inventoryStatus || 'available', 20),
    status: ['draft', 'published', 'disabled'].includes(input.status)
      ? input.status
      : 'draft'
  }
}

function sanitizeAccessory(input) {
  return {
    name: requiredString(input.name, '配饰名称', 40),
    description: requiredString(input.description, '配饰说明', 160),
    imageUrl: safeString(input.imageUrl, 500),
    colorTags: safeArray(input.colorTags),
    elementTags: safeArray(input.elementTags, 5),
    sceneTags: safeArray(input.sceneTags),
    primaryColorCodes: safeArray(input.primaryColorCodes, 3),
    elementCodes: safeArray(input.elementCodes, 5),
    sceneCodes: safeArray(input.sceneCodes),
    accessoryTypeCode: safeString(input.accessoryTypeCode, 40),
    priority: safeNumber(input.priority, 0, -100, 100),
    status: ['draft', 'published', 'disabled'].includes(input.status)
      ? input.status
      : 'draft'
  }
}

async function enabledDictionaries() {
  const result = await db.collection('tagDictionaries')
    .where({ enabled: true, isDeleted: command.neq(true) })
    .limit(100)
    .get()
  return result.data
}

async function enabledColorNamesByElement() {
  const colors = (await enabledDictionaries())
    .filter(item => item.type === 'color' && ELEMENT_NAME_BY_CODE[item.elementCode])
    .sort((a, b) => safeNumber(a.order) - safeNumber(b.order))

  return colors.reduce((map, item) => {
    const elementName = ELEMENT_NAME_BY_CODE[item.elementCode]
    map[elementName] = [...(map[elementName] || []), item.name]
    return map
  }, {})
}

function normalizeMaterial(kind, input, dictionaries) {
  try {
    return kind === 'outfit'
      ? normalizeOutfit(input, dictionaries)
      : normalizeAccessory(input, dictionaries)
  } catch (error) {
    throw new ApiError('VALIDATION_ERROR', error.message)
  }
}

async function saveMaterial(kind, payload, admin, requestId) {
  const dictionaries = await enabledDictionaries()
  const normalized = normalizeMaterial(kind, payload, dictionaries)
  return saveDocument(
    kind === 'outfit' ? 'outfits' : 'accessories',
    normalized,
    admin,
    requestId,
    kind === 'outfit' ? sanitizeOutfit : sanitizeAccessory
  )
}

// WorkBuddy 自动批量导入单条穿搭：接收图片 base64 + 中文标签名，云端完成
// 上传云存储拿 fileID、中文名→字典 code 转换、清洗并写入 outfits 集合（草稿态）。
async function botUploadOutfit(payload = {}, admin, requestId) {
  const imageBase64 = payload.imageBase64
  if (!imageBase64) throw new ApiError('BAD_REQUEST', '缺少图片数据 imageBase64')
  const fileName = payload.fileName || 'image.jpg'
  const ext = (fileName.match(/\.(\w+)$/) || [])[1] || 'jpg'
  let buffer
  try {
    buffer = Buffer.from(imageBase64, 'base64')
  } catch (e) {
    throw new ApiError('BAD_REQUEST', 'imageBase64 不是合法 base64')
  }
  if (!buffer.length) throw new ApiError('BAD_REQUEST', 'imageBase64 解码为空')

  const cloudPath = `outfits/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`
  let uploadRes
  try {
    uploadRes = await app.uploadFile({ cloudPath, fileContent: buffer })
  } catch (e) {
    throw new ApiError('INTERNAL', '云存储上传失败：' + e.message)
  }
  const coverUrl = uploadRes && uploadRes.fileID
  if (!coverUrl) throw new ApiError('INTERNAL', '云存储上传未返回 fileID')

  // 中文标签名 → 字典 code（找不到的标签跳过，不阻断整条记录）
  const dictionaries = await enabledDictionaries()
  const map = dictionaryMap(dictionaries)
  const findByTypeAndName = (type, name) => {
    const hit = [...map.values()].find(
      i => i.type === type && i.name === String(name).trim()
    )
    return hit ? hit.code : ''
  }
  const codesOf = (type, names) =>
    Array.isArray(names) ? names.map(n => findByTypeAndName(type, n)).filter(Boolean) : []

  const doc = {
    coverUrl,
    title: String(payload.title || '').slice(0, 50),
    description: String(payload.description || payload.title || '').slice(0, 500),
    primaryColorCodes: codesOf('color', payload.primaryColorNames),
    accentColorCodes: codesOf('color', payload.accentColorNames),
    sceneCodes: codesOf('scene', payload.sceneNames),
    seasonCodes: codesOf('season', payload.seasonNames),
    weatherCodes: codesOf('weather', payload.weatherNames),
    temperatureMin: payload.temperatureMin,
    temperatureMax: payload.temperatureMax,
    waterproof: Boolean(payload.waterproof),
    windproof: Boolean(payload.windproof),
    breathable: Boolean(payload.breathable),
    priority: payload.priority,
    inventoryStatus: payload.inventoryStatus || 'available',
    status: 'draft',
  }

  return saveDocument('outfits', doc, admin, requestId, sanitizeOutfit)
}

async function setMaterialStatus(kind, payload, admin, requestId) {
  if (payload.status === 'published') {
    const collectionName = kind === 'outfit' ? 'outfits' : 'accessories'
    const current = await getDocument(collectionName, payload.id)
    const normalized = normalizeMaterial(kind, current, await enabledDictionaries())
    try {
      validatePublishMaterial(kind, normalized)
    } catch (error) {
      throw new ApiError('VALIDATION_ERROR', error.message)
    }
  }
  return setStatus(
    kind === 'outfit' ? 'outfits' : 'accessories',
    payload,
    admin,
    requestId
  )
}

function sanitizeDictionary(input) {
  const types = ['element', 'color', 'scene', 'season', 'weather', 'accessoryType']
  const elements = ['metal', 'wood', 'water', 'fire', 'earth']
  const type = safeString(input.type, 30)
  if (!types.includes(type)) throw new ApiError('VALIDATION_ERROR', '字典类型无效')
  const colorHex = type === 'color' ? requiredString(input.colorHex, '颜色值', 20) : ''
  const elementCode = type === 'color' ? requiredString(input.elementCode, '五行归属', 20) : ''
  if (type === 'color' && !/^#[0-9a-f]{6}$/i.test(colorHex)) {
    throw new ApiError('VALIDATION_ERROR', '颜色值必须为6位十六进制')
  }
  if (type === 'color' && !elements.includes(elementCode)) {
    throw new ApiError('VALIDATION_ERROR', '颜色五行归属无效')
  }
  return {
    type,
    code: requiredString(input.code, '字典编码', 40),
    name: requiredString(input.name, '字典名称', 40),
    colorHex,
    elementCode,
    order: safeNumber(input.order, 0, -1000, 1000),
    enabled: input.enabled !== false,
    systemLocked: Boolean(input.systemLocked),
    status: 'published'
  }
}

async function saveDictionary(payload, admin, requestId) {
  const current = payload._id ? await getDocument('tagDictionaries', payload._id) : null
  const data = sanitizeDictionary({
    ...payload,
    type: current?.type || payload.type,
    code: current?.code || payload.code,
    systemLocked: current?.systemLocked || false
  })
  return saveDocument('tagDictionaries', payload, admin, requestId, () => data)
}

async function setDictionaryStatus(payload, admin, requestId) {
  const current = await getDocument('tagDictionaries', payload.id)
  if (current.type === 'element' && payload.enabled === false) {
    throw new ApiError('VALIDATION_ERROR', '五行字典不可停用')
  }
  if (safeNumber(payload.version, 0, 0) !== current.version) {
    throw new ApiError('VERSION_CONFLICT', '数据版本已变化，请刷新后重试')
  }
  await db.collection('tagDictionaries').doc(payload.id).update({
    enabled: payload.enabled !== false,
    version: current.version + 1,
    updatedAt: db.serverDate(),
    updatedBy: admin.uid
  })
  await writeAudit(admin, 'setStatus', 'tagDictionaries', payload.id, String(payload.enabled), requestId)
  return { updated: 1, version: current.version + 1 }
}

async function seedDefaultDictionaries(admin, requestId) {
  let created = 0
  let skipped = 0
  const activeDefaultColorCodes = new Set(
    DEFAULT_DICTIONARIES.filter(item => item.type === 'color').map(item => item.code)
  )
  for (const item of DEFAULT_DICTIONARIES) {
    const existing = await db.collection('tagDictionaries').where({
      type: item.type,
      code: item.code,
      isDeleted: command.neq(true)
    }).limit(1).get()
    if (existing.data.length) {
      skipped += 1
      continue
    }
    await db.collection('tagDictionaries').add({
      ...item,
      status: 'published',
      version: 1,
      createdAt: db.serverDate(),
      createdBy: admin.uid,
      updatedAt: db.serverDate(),
      updatedBy: admin.uid,
      isDeleted: false,
      deletedAt: null
    })
    created += 1
  }
  await db.collection('tagDictionaries').where({
    type: 'color',
    code: command.nin([...activeDefaultColorCodes]),
    isDeleted: command.neq(true)
  }).update({
    enabled: false,
    updatedAt: db.serverDate(),
    updatedBy: admin.uid
  })
  await writeAudit(admin, 'seedDefaults', 'tagDictionaries', '', `created=${created}`, requestId)
  return { created, skipped }
}

function sanitizeContent(input) {
  const allowedKeys = ['about', 'user_agreement', 'privacy', 'share_copy']
  if (!allowedKeys.includes(input.key)) {
    throw new ApiError('VALIDATION_ERROR', '不支持的内容类型')
  }
  return {
    key: input.key,
    title: requiredString(input.title, '标题', 80),
    content: requiredString(input.content, '正文', 10000),
    locale: safeString(input.locale || 'zh-CN', 20),
    status: ['draft', 'published', 'disabled'].includes(input.status)
      ? input.status
      : 'draft'
  }
}

async function publicContentGet(payload) {
  const key = requiredString(payload.key, '内容类型', 40)
  const locale = safeString(payload.locale || 'zh-CN', 20)
  const allowedKeys = ['about', 'user_agreement', 'privacy', 'share_copy']
  if (!allowedKeys.includes(key)) {
    throw new ApiError('VALIDATION_ERROR', '不支持的内容类型')
  }

  const result = await db.collection('contentConfigs').where({
    key,
    locale,
    status: 'published',
    isDeleted: command.neq(true)
  }).orderBy('updatedAt', 'desc').limit(1).get()

  const doc = result.data[0]
  if (!doc) {
    throw new ApiError('NOT_FOUND', '内容暂未发布')
  }

  return {
    key: doc.key,
    title: doc.title,
    content: doc.content,
    updatedAt: doc.updatedAt
  }
}

function sanitizeRecommendation(input) {
  return {
    date: requiredString(input.date, '日期', 10),
    calendar: input.calendar || {},
    colorAdvice: input.colorAdvice || { primary: [], secondary: [], avoid: [] },
    weatherSnapshot: input.weatherSnapshot || null,
    dressingAdvice: input.dressingAdvice || { text: '', tags: [] },
    skincareAdvice: input.skincareAdvice || { text: '' },
    bestOutfits: Array.isArray(input.bestOutfits) ? input.bestOutfits.slice(0, 12) : [],
    secondaryOutfits: Array.isArray(input.secondaryOutfits)
      ? input.secondaryOutfits.slice(0, 12)
      : [],
    accessoryIds: safeArray(input.accessoryIds, 12),
    ruleVersion: requiredString(input.ruleVersion, '规则版本', 30),
    generationMode: ['algorithm', 'manual', 'mixed'].includes(input.generationMode)
      ? input.generationMode
      : 'manual',
    manualOverride: Boolean(input.manualOverride),
    status: ['draft', 'published', 'disabled'].includes(input.status)
      ? input.status
      : 'draft'
  }
}

async function setStatus(collectionName, payload, admin, requestId) {
  const current = await getDocument(collectionName, payload.id)
  if (safeNumber(payload.version, 0, 0) !== current.version) {
    throw new ApiError('VERSION_CONFLICT', '数据版本已变化，请刷新后重试')
  }
  const status = safeString(payload.status, 20)
  if (!['draft', 'published', 'disabled'].includes(status)) {
    throw new ApiError('VALIDATION_ERROR', '非法状态')
  }
  await db.collection(collectionName).doc(payload.id).update({
    status,
    version: current.version + 1,
    updatedAt: db.serverDate(),
    updatedBy: admin.uid
  })
  await writeAudit(admin, 'setStatus', collectionName, payload.id, status, requestId)
  return { updated: 1, version: current.version + 1 }
}

async function removeDocument(collectionName, payload, admin, requestId) {
  const current = await getDocument(collectionName, payload.id)
  if (safeNumber(payload.version, 0, 0) !== current.version) {
    throw new ApiError('VERSION_CONFLICT', '数据版本已变化，请刷新后重试')
  }
  await db.collection(collectionName).doc(payload.id).update({
    status: 'disabled',
    isDeleted: true,
    deletedAt: db.serverDate(),
    updatedAt: db.serverDate(),
    updatedBy: admin.uid,
    version: current.version + 1
  })
  await writeAudit(admin, 'remove', collectionName, payload.id, '', requestId)
  return { removed: 1 }
}

function validatedDateRange(startDate, endDate) {
  try {
    return buildDateRange(startDate, endDate)
  } catch (error) {
    throw new ApiError('VALIDATION_ERROR', error.message)
  }
}

async function publicCalendarRange(payload) {
  const startDate = requiredString(payload.startDate, '开始日期', 10)
  const days = Math.min(7, Math.max(1, Number.parseInt(payload.days, 10) || 7))
  const [year, month, day] = startDate.split('-').map(Number)
  const end = new Date(Date.UTC(year, month - 1, day + days - 1))
  const endDate = [
    end.getUTCFullYear(),
    String(end.getUTCMonth() + 1).padStart(2, '0'),
    String(end.getUTCDate()).padStart(2, '0')
  ].join('-')

  const elementColors = await enabledColorNamesByElement()
  const dates = validatedDateRange(startDate, endDate)

  // 方案B（2026-11-02）：库优先、算兜底。
  // 后台「批量生成日历颜色」会把每日建议写入 dailyCalendarRecommendations；
  // 人工覆盖的记录 generationMode 仍为算法但 manualOverride=true。
  // 小程序优先读取库中已发布（已生成/已覆盖）的颜色建议；
  // 未生成或缺失的日期（如后台尚未批量生成的未来日期）才走实时算法补算，
  // 保证任意日期都有数据、且后台的批量生成/手动改色能真正生效到小程序。
  let storedMap = new Map()
  try {
    const storedRes = await db.collection('dailyCalendarRecommendations')
      .where({
        date: command.in(dates),
        isDeleted: command.neq(true)
      })
      .limit(1000)
      .get()
    storedMap = new Map((storedRes.data || []).map(doc => [doc.date, doc]))
  } catch (err) {
    // 读库失败不阻断主流程，降级为纯实时算法
    console.error('[publicRange] 读取日历覆盖记录失败，降级为实时算法:', err)
  }

  return {
    days: dates.map(date => {
      const stored = storedMap.get(date)
      if (stored && stored.colorAdvice && stored.calendar) {
        return {
          date,
          calendar: stored.calendar,
          colorAdvice: stored.colorAdvice,
          ruleVersion: stored.ruleVersion || '2026.1',
          generationMode: stored.generationMode || 'algorithm',
          manualOverride: !!stored.manualOverride,
          status: stored.status || 'draft'
        }
      }
      return buildCalendarRecommendation(date, '2026.1', elementColors)
    })
  }
}

// 生成每日建议时一次性备好素材库与字典，避免逐天重复查库。
// 颜色建议里的 colors 是中文名，素材里的颜色是字典 code，这里同时产出 code -> 中文名映射。
async function loadAutoFillContext() {
  const [dictionaries, outfitResult, accessoryResult] = await Promise.all([
    enabledDictionaries(),
    db.collection('outfits').where({
      status: 'published',
      isDeleted: command.neq(true)
    }).limit(100).get(),
    db.collection('accessories').where({
      status: 'published',
      isDeleted: command.neq(true)
    }).limit(100).get()
  ])

  const nameByCode = {}
  const elementColors = {}
  for (const item of dictionaries || []) {
    if (!item.code) continue
    nameByCode[item.code] = item.name
    if (item.type === 'color' && ELEMENT_NAME_BY_CODE[item.elementCode]) {
      const element = ELEMENT_NAME_BY_CODE[item.elementCode]
      if (!elementColors[element]) elementColors[element] = []
      if (!elementColors[element].includes(item.name)) elementColors[element].push(item.name)
    }
  }

  return {
    nameByCode,
    elementColors,
    outfits: outfitResult.data || [],
    accessories: accessoryResult.data || []
  }
}

async function generateRecommendations(payload, admin, requestId) {
  const dates = validatedDateRange(payload.startDate, payload.endDate)
  const ruleVersion = requiredString(payload.ruleVersion, '规则版本', 30)

  const [existingResult, calendarResult, context] = await Promise.all([
    db.collection('dailyRecommendations')
      .where({ date: command.in(dates), isDeleted: command.neq(true) })
      .limit(1000).get(),
    db.collection('dailyCalendarRecommendations')
      .where({ date: command.in(dates), isDeleted: command.neq(true) })
      .limit(1000).get(),
    loadAutoFillContext()
  ])

  const existingMap = new Map((existingResult.data || []).map(item => [item.date, item]))
  const calendarMap = new Map((calendarResult.data || []).map(item => [item.date, item]))
  // 勾选「覆盖已有草稿」时，只回填未发布且未人工调整过的记录，绝不覆盖运营成果
  const overwriteDraft = payload.overwriteDraft === true
  // 勾选「刷新已发布」时，用最新素材库重排「已发布 + 未人工调整」的记录，保持 published 状态。
  // 解决「新素材已上传、小程序却仍展示旧素材」：发布快照锁的是素材 ID，必须主动重排才会换。
  // 人工调整过（manualOverride=true）的记录一律跳过，绝不覆盖运营排版。
  const refreshPublished = payload.refreshPublished === true

  const drafts = []
  const updates = []
  let skipped = 0
  for (const date of dates) {
    // 优先用后台「日历与颜色」已生成/人工覆盖的版本，缺失才按同源算法实时补算
    const stored = calendarMap.get(date)
    const adviceDoc = (stored && stored.calendar && stored.colorAdvice)
      ? stored
      : buildCalendarRecommendation(date, ruleVersion, context.elementColors)
    const fill = buildAutoFill({
      colorAdvice: adviceDoc.colorAdvice,
      outfits: context.outfits,
      accessories: context.accessories,
      nameByCode: context.nameByCode
    })
    const content = {
      calendar: adviceDoc.calendar || {},
      colorAdvice: adviceDoc.colorAdvice,
      ...fill
    }
    const existing = existingMap.get(date)

    if (existing) {
      // 刷新已发布：仅「已发布 + 未人工调整」，重排后保持 published（不回退成草稿）
      const canRefresh = refreshPublished
        && existing.status === 'published'
        && existing.manualOverride !== true
      // 覆盖草稿：仅「未发布 + 未人工调整」，沿用原语义
      const canOverwrite = overwriteDraft
        && existing.status !== 'published'
        && existing.manualOverride !== true
      if (!canRefresh && !canOverwrite) {
        skipped += 1
        continue
      }
      const patch = {
        ...content,
        ruleVersion,
        updatedAt: db.serverDate(),
        updatedBy: admin.uid,
        version: safeNumber(existing.version, 1, 1) + 1
      }
      if (canRefresh) {
        // 保持发布态并重刷 publishAt，保证线上立即按新素材 ID 取数
        patch.status = 'published'
        patch.publishAt = db.serverDate()
      }
      updates.push({ id: existing._id, patch })
      continue
    }

    drafts.push({
      date,
      ...content,
      weatherSnapshot: null,
      dressingAdvice: { text: '', tags: [] },
      skincareAdvice: { text: '' },
      ruleVersion,
      generationMode: 'algorithm',
      manualOverride: false,
      status: 'draft',
      version: 1,
      createdAt: db.serverDate(),
      createdBy: admin.uid,
      updatedAt: db.serverDate(),
      updatedBy: admin.uid,
      isDeleted: false,
      deletedAt: null
    })
  }

  // 5 条一批并发写入，避免整月串行写把云函数拖到超时
  for (let i = 0; i < drafts.length; i += 5) {
    await Promise.all(drafts.slice(i, i + 5).map(doc =>
      db.collection('dailyRecommendations').add(doc)
    ))
  }
  for (let i = 0; i < updates.length; i += 5) {
    await Promise.all(updates.slice(i, i + 5).map(item =>
      db.collection('dailyRecommendations').doc(item.id).update(item.patch)
    ))
  }

  // 素材库不足时如实回报，前端提示运营先补素材，避免「生成了但发不出去」
  const unfilled = [...drafts, ...updates.map(item => item.patch)].filter(doc =>
    doc.bestOutfits.length < 3 || doc.secondaryOutfits.length < 3 || doc.accessoryIds.length < 1
  ).length

  await writeAudit(
    admin,
    'generate',
    'dailyRecommendations',
    '',
    `${payload.startDate}~${payload.endDate}, generated=${drafts.length}, updated=${updates.length}`,
    requestId
  )
  return { generated: drafts.length, updated: updates.length, skipped, unfilled }
}

async function generateCalendarRecommendations(payload, admin, requestId) {
  const dates = validatedDateRange(payload.startDate, payload.endDate)
  const ruleVersion = requiredString(payload.ruleVersion, '规则版本', 30)
  const elementColors = await enabledColorNamesByElement()
  let generated = 0
  let skipped = 0

  for (const date of dates) {
    const draft = buildCalendarRecommendation(date, ruleVersion, elementColors)
    const existing = await db.collection('dailyCalendarRecommendations').where({
      date,
      isDeleted: command.neq(true)
    }).limit(1).get()

    if (existing.data.length) {
      const existingDoc = existing.data[0]
      if (existingDoc.generationMode === 'algorithm' && existingDoc.manualOverride !== true) {
        await db.collection('dailyCalendarRecommendations').doc(existingDoc._id).update({
          ...draft,
          version: safeNumber(existingDoc.version, 1, 1) + 1,
          updatedAt: db.serverDate(),
          updatedBy: admin.uid
        })
        generated += 1
      } else {
        skipped += 1
      }
      continue
    }

    const result = await insertCalendarRecommendation(() =>
      db.collection('dailyCalendarRecommendations').add({
        ...draft,
        version: 1,
        createdAt: db.serverDate(),
        createdBy: admin.uid,
        updatedAt: db.serverDate(),
        updatedBy: admin.uid,
        isDeleted: false,
        deletedAt: null
      })
    )
    if (result === 'generated') generated += 1
    else skipped += 1
  }

  await writeAudit(
    admin,
    'generate',
    'dailyCalendarRecommendations',
    '',
    `${payload.startDate}~${payload.endDate}, generated=${generated}`,
    requestId
  )
  return { generated, skipped }
}

// 定时任务专用：生成指定月份整月日历颜色数据。
// 复用 generateCalendarRecommendations 的写库逻辑（跳过 manualOverride 记录），
// 以 system 身份写入，供 calendarAutoGen 定时器调用。
async function autoGenerateMonth(payload, requestId) {
  const ruleVersion = requiredString(payload.ruleVersion, '规则版本', 30)
  const startDate = requiredString(payload.startDate, '开始日期', 10)
  const endDate = requiredString(payload.endDate, '结束日期', 10)
  const systemAdmin = { uid: 'system-auto-gen', role: 'system' }
  const result = await generateCalendarRecommendations(
    { startDate, endDate, ruleVersion },
    systemAdmin,
    requestId
  )
  await writeAudit(
    systemAdmin,
    'generate.auto',
    'dailyCalendarRecommendations',
    '',
    `${startDate}~${endDate}, generated=${result.generated}`,
    requestId
  )
  return result
}

// 「查看/调整」抽屉里的一键挑选：只算结果不写库，运营确认后由 save 落库。
async function autoFillRecommendation(payload) {
  const date = requiredString(payload.date, '日期', 10)
  const context = await loadAutoFillContext()
  const calendarResult = await db.collection('dailyCalendarRecommendations')
    .where({ date, isDeleted: command.neq(true) })
    .limit(1).get()
  const stored = calendarResult.data[0]
  const colorAdvice = (stored && stored.colorAdvice)
    ? stored.colorAdvice
    : buildCalendarRecommendation(date, '2026.1', context.elementColors).colorAdvice

  return buildAutoFill({
    colorAdvice,
    outfits: context.outfits,
    accessories: context.accessories,
    nameByCode: context.nameByCode
  })
}

// 单条发布与批量发布共用同一套内容完整性校验，避免两套规则漂移。
function missingPublishFields(doc) {
  const missing = []
  if ((doc.bestOutfits || []).length < 3) missing.push('最佳穿搭不足3套')
  if ((doc.secondaryOutfits || []).length < 3) missing.push('次佳穿搭不足3套')
  if ((doc.accessoryIds || []).length < 1) missing.push('缺少幸运配饰')
  return missing
}

async function publishRecommendation(payload, admin, requestId) {
  const current = await getDocument('dailyRecommendations', payload.id)
  if (safeNumber(payload.version, 0, 0) !== current.version) {
    throw new ApiError('VERSION_CONFLICT', '建议版本已变化，请刷新后重试')
  }
  const missing = missingPublishFields(current)
  if (missing.length) {
    throw new ApiError('VALIDATION_ERROR', `发布前需补齐：${missing.join('、')}`)
  }
  await db.collection('dailyRecommendations').doc(payload.id).update({
    status: 'published',
    publishAt: db.serverDate(),
    version: current.version + 1,
    updatedAt: db.serverDate(),
    updatedBy: admin.uid
  })
  await writeAudit(admin, 'publish', 'dailyRecommendations', payload.id, current.date, requestId)
  return { published: 1, version: current.version + 1 }
}

// 批量发布：逐条独立校验，单条失败不影响其它记录，返回可展示的明细。
async function batchPublishRecommendations(payload, admin, requestId) {
  const ids = Array.isArray(payload.ids)
    ? [...new Set(payload.ids.filter(id => typeof id === 'string' && id))].slice(0, 100)
    : []
  if (!ids.length) {
    throw new ApiError('VALIDATION_ERROR', '请先选择要发布的穿搭详情')
  }

  // 一次批量读取 + 分批并发写入：整月 31 天也能在云函数 15 秒超时内跑完
  const result = await db.collection('dailyRecommendations')
    .where({ _id: command.in(ids) })
    .limit(100)
    .get()
  const docMap = new Map((result.data || []).map(doc => [doc._id, doc]))

  const details = []
  const toPublish = []
  let skipped = 0

  for (const id of ids) {
    const current = docMap.get(id)
    if (!current || current.isDeleted) {
      skipped += 1
      details.push({ id, ok: false, reason: '记录不存在或已删除' })
      continue
    }
    if (current.status === 'published') {
      skipped += 1
      details.push({ id, date: current.date, ok: false, reason: '已发布，无需重复操作' })
      continue
    }
    const missing = missingPublishFields(current)
    if (missing.length) {
      skipped += 1
      details.push({ id, date: current.date, ok: false, reason: missing.join('、') })
      continue
    }
    toPublish.push(id)
    details.push({ id, date: current.date, ok: true, reason: '已发布' })
  }

  for (let i = 0; i < toPublish.length; i += 5) {
    await Promise.all(toPublish.slice(i, i + 5).map(id => {
      const current = docMap.get(id)
      return db.collection('dailyRecommendations').doc(id).update({
        status: 'published',
        publishAt: db.serverDate(),
        version: safeNumber(current.version, 1, 1) + 1,
        updatedAt: db.serverDate(),
        updatedBy: admin.uid
      })
    }))
  }

  await writeAudit(
    admin,
    'publish.batch',
    'dailyRecommendations',
    '',
    `selected=${ids.length}, published=${toPublish.length}, skipped=${skipped}`,
    requestId
  )
  return { published: toPublish.length, skipped, details }
}

// 定时任务专用：生成次月整月每日建议草稿。
// 与 calendarRecommendations.autoGenerateMonth 平行，由 recommendationAutoGen 在月末调用。
async function autoGenerateMonthRecommendations(payload, requestId) {
  const startDate = requiredString(payload.startDate, '开始日期', 10)
  const endDate = requiredString(payload.endDate, '结束日期', 10)
  const ruleVersion = requiredString(payload.ruleVersion, '规则版本', 30)
  const systemAdmin = { uid: 'system-auto-gen', role: 'system' }
  const result = await generateRecommendations(
    { startDate, endDate, ruleVersion },
    systemAdmin,
    requestId
  )
  await writeAudit(
    systemAdmin,
    'generate.auto',
    'dailyRecommendations',
    '',
    `${startDate}~${endDate}, generated=${result.generated}`,
    requestId
  )
  return result
}

async function dashboardSummary() {
  const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const [
    users,
    checkins,
    collections,
    published,
    drafts
  ] = await Promise.all([
    db.collection('users').count(),
    db.collection('checkins').where({ date: today }).count(),
    db.collection('collections').count(),
    db.collection('dailyRecommendations').where({ status: 'published' }).count(),
    db.collection('dailyRecommendations').where({ status: 'draft' }).count()
  ])
  const pointResult = await db.collection('users').field({ totalPoints: true }).limit(1000).get()
  const pointIssued = pointResult.data.reduce(
    (sum, user) => sum + safeNumber(user.totalPoints, 0, 0),
    0
  )
  return {
    userCount: users.total,
    checkinCount: checkins.total,
    collectionCount: collections.total,
    publishedRecommendationCount: published.total,
    draftRecommendationCount: drafts.total,
    pointIssued
  }
}

async function listUsers(payload) {
  const { page, pageSize } = pageArgs(payload)
  const where = {}
  if (payload.status) where.status = payload.status
  if (payload.keyword) {
    where.nickName = db.RegExp({
      regexp: safeString(payload.keyword, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      options: 'i'
    })
  }
  const collection = db.collection('users').where(where)
  const [dataResult, countResult] = await Promise.all([
    collection.skip((page - 1) * pageSize).limit(pageSize).get(),
    collection.count()
  ])

  const rawList = dataResult.data || []

  // 头像在小程序端存的是 cloud:// 文件 ID，浏览器无法直接加载，
  // 这里批量换取 https 临时地址；换取失败则保留原值，不影响列表展示。
  const cloudFileIds = rawList
    .map(u => u.avatarUrl)
    .filter(id => typeof id === 'string' && id.startsWith('cloud://'))
  const urlMap = {}
  if (cloudFileIds.length) {
    try {
      const tempRes = await app.getTempFileURL({ fileList: cloudFileIds })
      for (const item of tempRes.fileList || []) {
        if (item && item.tempFileURL) urlMap[item.fileID] = item.tempFileURL
      }
    } catch (err) {
      console.error('listUsers getTempFileURL failed:', err)
    }
  }

  // 历史用户可能没有 lastActiveAt，用最近更新/创建时间兜底，保证“最近活跃”列有值。
  const list = rawList.map(u => {
    const avatarUrl =
      u.avatarUrl && u.avatarUrl.startsWith('cloud://') && urlMap[u.avatarUrl]
        ? urlMap[u.avatarUrl]
        : u.avatarUrl
    return {
      ...u,
      avatarUrl,
      lastActiveAt: u.lastActiveAt || u.updateTime || u.createTime
    }
  })

  return { list, page, pageSize, total: countResult.total }
}

async function adjustPoints(payload, admin, requestId) {
  const userId = requiredString(payload.userId, '用户ID', 100)
  const amount = safeNumber(payload.amount, 0, -10000, 10000)
  const reason = requiredString(payload.reason, '调整原因', 200)
  const idempotencyKey = requiredString(payload.idempotencyKey, '幂等键', 100)
  if (!amount) throw new ApiError('VALIDATION_ERROR', '积分变化量不能为0')

  const duplicated = await db.collection('pointLedger').where({ idempotencyKey }).limit(1).get()
  if (duplicated.data.length) throw new ApiError('DUPLICATE', '该积分调整已处理')
  const user = await getDocument('users', userId)
  if ((user.points || 0) + amount < 0) {
    throw new ApiError('VALIDATION_ERROR', '扣减后积分不能小于0')
  }

  const result = await db.runTransaction(async transaction => {
    const latestResult = await transaction.collection('users').doc(userId).get()
    const latest = firstDocument(latestResult)
    if (!latest) throw new ApiError('NOT_FOUND', '用户不存在')
    if ((latest.points || 0) + amount < 0) {
      throw new ApiError('VALIDATION_ERROR', '扣减后积分不能小于0')
    }
    await transaction.collection('users').doc(userId).update({
      points: command.inc(amount),
      totalPoints: amount > 0 ? command.inc(amount) : command.inc(0)
    })
    const ledgerResult = await transaction.collection('pointLedger').add({
      _openid: user._openid || '',
      userId,
      amount,
      balanceAfter: (latest.points || 0) + amount,
      type: 'admin_adjustment',
      reason,
      idempotencyKey,
      operatorUid: admin.uid,
      createdAt: db.serverDate()
    })
    return { userId, amount, ledgerId: ledgerResult._id }
  })
  await writeAudit(admin, 'points.adjust', 'users', userId, `${amount}: ${reason}`, requestId)
  return result
}

async function getConfigs() {
  const result = await db.collection('appConfigs').where({
    key: command.in(['checkin', 'unlock'])
  }).get()
  const map = Object.fromEntries(result.data.map(item => [item.key, item.value]))
  return {
    checkin: map.checkin || {
      basePoints: 1,
      multipliers: [
        { multiplier: 2, weight: 50 },
        { multiplier: 3, weight: 30 },
        { multiplier: 4, weight: 15 },
        { multiplier: 5, weight: 5 }
      ]
    },
    unlock: map.unlock || { freeDays: 3, adUnlockDays: 4, costPoints: 5 }
  }
}

async function saveConfigs(payload, admin, requestId) {
  const multipliers = Array.isArray(payload.checkin?.multipliers)
    ? payload.checkin.multipliers.map(item => ({
        multiplier: safeNumber(item.multiplier, 2, 2, 5),
        weight: safeNumber(item.weight, 0, 0, 100)
      }))
    : []
  const totalWeight = multipliers.reduce((sum, item) => sum + item.weight, 0)
  if (totalWeight !== 100) {
    throw new ApiError('VALIDATION_ERROR', '签到倍率概率之和必须等于100')
  }
  const values = {
    checkin: {
      basePoints: safeNumber(payload.checkin?.basePoints, 1, 1, 100),
      multipliers
    },
    unlock: {
      freeDays: safeNumber(payload.unlock?.freeDays, 3, 1, 7),
      adUnlockDays: safeNumber(payload.unlock?.adUnlockDays, 4, 1, 14),
      costPoints: safeNumber(payload.unlock?.costPoints, 5, 1, 999)
    }
  }
  for (const [key, value] of Object.entries(values)) {
    const existing = await db.collection('appConfigs').where({ key }).limit(1).get()
    if (existing.data.length) {
      await db.collection('appConfigs').doc(existing.data[0]._id).update({
        value,
        updatedAt: db.serverDate(),
        updatedBy: admin.uid
      })
    } else {
      await db.collection('appConfigs').add({
        key,
        value,
        createdAt: db.serverDate(),
        updatedAt: db.serverDate(),
        updatedBy: admin.uid
      })
    }
  }
  await writeAudit(admin, 'configs.save', 'appConfigs', '', 'checkin,unlock', requestId)
  return values
}

async function route(action, payload, admin, requestId) {
  if (action === 'dashboard.summary') return dashboardSummary()
  if (action === 'dictionaries.save') {
    return saveDictionary(payload, admin, requestId)
  }
  if (action === 'dictionaries.setStatus') {
    return setDictionaryStatus(payload, admin, requestId)
  }
  if (action === 'dictionaries.seedDefaults') {
    return seedDefaultDictionaries(admin, requestId)
  }
  if (action === 'outfits.setStatus') {
    return setMaterialStatus('outfit', payload, admin, requestId)
  }
  if (action === 'accessories.setStatus') {
    return setMaterialStatus('accessory', payload, admin, requestId)
  }

  const [domain, operation] = action.split('.')
  const collectionName = COLLECTION_MAP[domain]
  if (collectionName) {
    if (operation === 'list') {
      const searchField = domain === 'outfits'
        ? 'title'
        : domain === 'accessories'
          ? 'name'
          : domain === 'dictionaries'
            ? 'name'
          : domain === 'content'
            ? 'title'
            : null
      return listCollection(collectionName, payload, searchField)
    }
    if (operation === 'get') return getDocument(collectionName, payload.id)
    if (operation === 'remove') {
      return removeDocument(collectionName, payload, admin, requestId)
    }
    if (operation === 'setStatus') {
      return setStatus(collectionName, payload, admin, requestId)
    }
  }

  if (action === 'outfits.botUpload') {
    return botUploadOutfit(payload, admin, requestId)
  }
  if (action === 'outfits.save') {
    return saveMaterial('outfit', payload, admin, requestId)
  }
  if (action === 'accessories.save') {
    return saveMaterial('accessory', payload, admin, requestId)
  }
  if (action === 'recommendations.save') {
    return saveDocument(
      'dailyRecommendations',
      payload,
      admin,
      requestId,
      sanitizeRecommendation
    )
  }
  if (action === 'calendarRecommendations.generate') {
    return generateCalendarRecommendations(payload, admin, requestId)
  }
  if (action === 'recommendations.generate') {
    return generateRecommendations(payload, admin, requestId)
  }
  if (action === 'recommendations.autoFill') {
    return autoFillRecommendation(payload)
  }
  if (action === 'recommendations.publish') {
    return publishRecommendation(payload, admin, requestId)
  }
  if (action === 'recommendations.batchPublish') {
    return batchPublishRecommendations(payload, admin, requestId)
  }
  if (action === 'recommendations.unpublish') {
    return setStatus(
      'dailyRecommendations',
      { ...payload, status: 'draft' },
      admin,
      requestId
    )
  }
  if (action === 'content.save') {
    const locale = payload.locale || 'zh-CN'
    let duplicate = await db.collection('contentConfigs').where({
      key: payload.key,
      locale,
      isDeleted: command.neq(true)
    }).limit(1).get()
    // 历史脏记录把字段包在 data 子对象里；只按顶层 key 查会查不到，
    // 导致每次保存都新增一条重复记录。这里补一次嵌套字段查询。
    if (!duplicate.data.length) {
      duplicate = await db.collection('contentConfigs').where({
        'data.key': payload.key,
        'data.locale': locale,
        isDeleted: command.neq(true)
      }).limit(1).get()
    }
    if (!payload._id && duplicate.data.length) {
      payload._id = duplicate.data[0]._id
      payload.version = duplicate.data[0].version || duplicate.data[0].data?.version
    }
    return saveDocument('contentConfigs', payload, admin, requestId, sanitizeContent)
  }
  if (action === 'content.publish') {
    return setStatus(
      'contentConfigs',
      { ...payload, status: 'published' },
      admin,
      requestId
    )
  }
  if (action === 'users.list') return listUsers(payload)
  if (action === 'users.get') return getDocument('users', payload.id)
  if (action === 'users.pointLedger') {
    return listCollection(
      'pointLedger',
      { ...payload, userId: payload.id },
      null,
      'createdAt'
    )
  }
  if (action === 'points.adjust') return adjustPoints(payload, admin, requestId)
  if (action === 'configs.get') return getConfigs()
  if (action === 'configs.save') return saveConfigs(payload, admin, requestId)
  if (action === 'audit.list') {
    return listCollection('auditLogs', payload, null, 'createdAt')
  }

  throw new ApiError('NOT_FOUND', '不支持的后台操作')
}

exports.main = async (event = {}, context = {}) => {
  const requestId = context.requestId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    const action = requiredString(event.action, 'action', 80)

    // 定时任务专用入口：由 calendarAutoGen 在月末触发，生成次月整月数据。
    // 以 __timer__ 标记校验来源，禁止外部随意调用（不进入管理员鉴权）。
    if (action === 'calendarRecommendations.autoGenerateMonth') {
      if (event.__timer__ !== true) {
        throw new ApiError('FORBIDDEN', '该操作仅限定时任务调用')
      }
      return success(await autoGenerateMonth(event.payload || {}, requestId), requestId)
    }
    if (action === 'recommendations.autoGenerateMonth') {
      if (event.__timer__ !== true) {
        throw new ApiError('FORBIDDEN', '该操作仅限定时任务调用')
      }
      return success(
        await autoGenerateMonthRecommendations(event.payload || {}, requestId),
        requestId
      )
    }

    if (!(action in ACTION_PERMISSIONS)) {
      throw new ApiError('NOT_FOUND', '不支持的后台操作')
    }

    if (action === 'calendarRecommendations.publicRange') {
      return success(await publicCalendarRange(event.payload || {}), requestId)
    }

    if (action === 'content.publicGet') {
      return success(await publicContentGet(event.payload || {}), requestId)
    }

    // 机器凭证入口（WorkBuddy 自动批量导入等场景）：携带约定 serviceKey 的请求
    // 直接以 super_admin 身份执行，跳过微信登录校验。密钥来自云函数环境变量 ADMIN_SERVICE_KEY，
    // 仅本地保存、可随时在控制台/环境变量吊销，不进入代码仓库。
    const SERVICE_KEY = process.env.ADMIN_SERVICE_KEY || ''
    if (SERVICE_KEY && event.serviceKey && event.serviceKey === SERVICE_KEY) {
      const botAdmin = {
        uid: 'service-bot',
        displayName: 'WorkBuddy 自动导入',
        role: 'super_admin',
        status: 'active',
        permissions: ['*'],
      }
      const data = await route(action, event.payload || {}, botAdmin, requestId)
      return success(data, requestId)
    }

    // 路径②（机器凭证，见下方 SERVICE_KEY 分支）已在上方面短路返回；
    // 此处走路径①：解析 Web SDK 注入的管理员身份。
    const uid = resolveUid(event)

    // auth.me 必须返回经过管理员名单校验的管理员身份。
    // 普通 CloudBase 用户不是后台管理员，不能包装成成功响应。
    if (action === 'auth.me') {
      const admin = await getAdmin(uid)
      return success(admin, requestId)
    }

    // 其他操作必须登录
    const admin = await getAdmin(uid)
    assertPermission(admin, ACTION_PERMISSIONS[action])
    const data = await route(action, event.payload || {}, admin, requestId)
    return success(data, requestId)
  } catch (error) {
    return failure(error, requestId)
  }
}
