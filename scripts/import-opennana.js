#!/usr/bin/env node
/**
 * 清洗、去重、按主题精准重分类 OpenNana 免费提示词，并按 Plan A 融入统一内容大类：
 *   - 保留 data/works.json 仅存放精选原库（避免单文件超 GitHub 50 MB 警告线）
 *   - 将清洗重分类后的 OpenNana 数据按每片 5,000 条存入 data/opennana/part-*.json
 *   - 更新 data/categories.json（统一 14 大类，含 curatedCount 与总 count）、data/summary.json、data/catalog.csv、data/index.md
 *   - 复制精选本地封面到 images/opennana/
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = 'opennana';
const SOURCE_PAGE = 'https://opennana.com/awesome-prompt-gallery/';
const PART_SIZE = 5000;

const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf('--' + name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const manifestPath = path.resolve(arg('manifest', path.join(ROOT, '..', 'opennana-export', 'prompts', 'index.json')));
const shardsDir = path.dirname(manifestPath);
const mediaDir = path.resolve(arg('media', path.join(ROOT, '..', 'opennana-export', 'prompt-media')));

const worksPath = path.join(ROOT, 'data', 'works.json');
const categoriesPath = path.join(ROOT, 'data', 'categories.json');
const summaryPath = path.join(ROOT, 'data', 'summary.json');
const catalogPath = path.join(ROOT, 'data', 'catalog.csv');
const indexMdPath = path.join(ROOT, 'data', 'index.md');
const opennanaDir = path.join(ROOT, 'data', 'opennana');
const localCoverOut = path.join(ROOT, 'images', 'opennana');

const existingWorks = JSON.parse(fs.readFileSync(worksPath, 'utf8'));
const existingCatsDoc = JSON.parse(fs.readFileSync(categoriesPath, 'utf8'));
const previousSummary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (!Array.isArray(manifest.items) || !manifest.items.length) throw new Error('manifest items missing');

const detailById = new Map();
for (let shardIndex = 0; shardIndex < manifest.shardCount; shardIndex += 1) {
  const shardFile = path.join(shardsDir, 'shard-' + String(shardIndex).padStart(3, '0') + '.json');
  const rows = JSON.parse(fs.readFileSync(shardFile, 'utf8'));
  for (const row of rows) detailById.set(Number(row.i), row);
}

// 1) 提取并保持精选原库纯净（不混入 OpenNana，确保 data/works.json 始终 ~21 MB）
const originalWorks = existingWorks
  .filter((work) => work.source !== SOURCE)
  .sort((a, b) => a.seq - b.seq);
for (let i = 0; i < originalWorks.length; i += 1) {
  if (originalWorks[i].seq !== i + 1) throw new Error('original works seq is not contiguous at ' + originalWorks[i].id);
}

// 原库分类元信息（不含旧的「开放图库」和新增的两个纯主题大类）
const NEW_CAT_DESCRIPTIONS = {
  '自然风景': '山川湖海、日落星空、城市夜景、天气氛围与奇幻自然景观',
  '修图编辑': '老照片修复、高清还原、图生图换装、换背景与风格转绘指令',
};
const origCatMap = new Map();
for (const c of existingCatsDoc.categories) {
  if (c.name === '开放图库') continue;
  origCatMap.set(c.name, c.description || '');
}

// 2) 主体优先 + 加权打分分类器（V3）
const RE_HUMAN_SUBJ = /人像|肖像|写真|少女|女生|女性|女子|女士|美女|美人|小姐|双姝|神女|仙女|佳丽|女孩|男孩|男性|男子|男士|男人|女人|情侣|双人|闺蜜|合照|合影|模特|御姐|甜妹|辣妹|女神|新娘|孕妇|儿童|小孩|婴儿|老人|女郎|女球迷|明星|偶像|网红|\bOL\b|职员|学生|学姐|学妹|公主|王女|女王|名媛|贵妇|绅士|帅哥|型男|潮男|舞者|歌手|博主|时尚大片|时装大片|时尚摄影|高定|穿搭|街拍|裙摆|连衣裙|长裙|真丝裙|晚礼服|西装|汉服|旗袍|和服|JK|洛丽塔|coser|cosplay|肖像照|人物摄影|腹肌|妆容|portrait|woman|girl|female|man|boy|couple|model|selfie|fashion editorial|fashion photo/i;
const RE_HUMAN_PROMPT = /一名(?:年轻|成年|东亚|亚洲|欧美|日本|韩国|中国)?(?:女性|女生|少女|女孩|女子|男性|男子|男孩)|young (?:asian |east asian |japanese |korean )?(?:woman|girl|man)|portrait of a|主体[：:].{0,25}(?:女|男|少女|人物)|人物[：:]/i;
const RE_SEXY = /性感|比基尼|泳装|泳衣|内衣|蕾丝内衣|黑丝|白丝|丝袜|网袜|吊带袜|纯欲|酥胸|丰满|事业线|露背|深V|低胸|透视装|浴袍|床照|情趣|尤物|妩媚|撩衣|bikini|lingerie|sensual|boudoir|cleavage|fishnet|stockings|sexy/i;
const RE_SNAPSHOT = /随手拍|抓拍|日常拍|生活照|对镜自拍|镜子自拍|对镜|自拍|ccd|胶片抓拍|手机拍摄|iphone|实拍感|快照|快照风|candid|mirror selfie|snapshot|point and shoot/i;
const RE_POSTER = /海报|封面|杂志封面|电影封面|排版|信息图|手账|拼贴|九宫格|9宫格|16宫格|四宫格|三联|分镜图|分镜|名片|菜单|书封|书籍装帧|宣传单|主视觉|广告海报|招聘海报|节日海报|日历|票根|邮票|食谱页|图解|流程图|PPT|卡片设计|贺卡|poster|magazine cover|infographic|collage|typography|editorial layout|flyer|banner|movie poster|book cover|contact sheet|接触表/i;
const RE_EDIT_TITLE = /修图|修复|手部修复|手指优化|换背景|换装|换发型|换脸|图生图|老照片|去水印|去路人|扩图|溶图|融图|场景融合|跨图|身份参考|真人实拍效果转换|转绘|高清修复|真实上色|改图|抠图|restore|retouch|inpaint|replace background|outfit swap|face swap|image-to-image|img2img|photo restoration/i;
const RE_ANIME = /动漫|二次元|日漫|国漫|美漫|番剧|日本动画|动画截图|手绘动画|\bOVA\b|赛璐璐|立绘|角色设定|三视图|q版|chibi|萌系|萌妹|吉卜力|新海诚|皮克斯|迪士尼|卡通|动画风|3d卡通|日系插画|像素风|像素艺术|anime|manga|cel shading|waifu|otaku|vtuber|ghibli|pixar|disney|cartoon|pixel art/i;
const RE_ILLUST = /插画|绘本|水彩|油画|版画|木刻|剪纸|纸艺|折纸|涂鸦|水墨|国画|工笔|素描|速写|彩铅|粉彩|厚涂|漫画|条漫|四格|绘卷|波普|构成主义|浮世绘|抽象艺术|超现实|微缩|等距|盲盒|粘土|毛毡|针织|刺绣|陶瓷雕塑|拼豆|乐高|雕塑|奇幻艺术|illustration|watercolor|oil painting|paper-craft|papercraft|doodle|sketch|comic|gouache|ukiyo-e|surreal|isometric|miniature|diorama|claymation|felt/i;
const RE_GAME = /游戏|原神|英雄联盟|王者荣耀|黑神话|明日方舟|崩坏|绝区零|赛博朋克2077|魔兽|高达|机甲战士|rpg|mmorpg|手游|主机游戏|游戏界面|游戏角色|卡牌|塔罗牌|技能图标|道具图标|game ui|game art|gacha|genshin|league of legends|gundam|mecha/i;
const RE_VEHICLE = /汽车|跑车|超跑|赛车|越野车|老爷车|摩托|机车|自行车|电动车|火车|高铁|飞机|战机|飞船|太空船|游艇|军舰|坦克|机械|引擎|发动机|汽车拆解|工业机械|\bcar\b|supercar|sports car|vehicle|motorcycle|aircraft|spaceship|train|yacht|engine|automobile/i;
const RE_PRODUCT = /产品|商品|电商|静物|广告摄影|产品摄影|商拍|包装|瓶身|香水|口红|化妆品|护肤品|精华液|精华|手表|腕表|珠宝|戒指|项链|耳环|球鞋|运动鞋|耳机|手机壳|音箱|相机机身|家电|家具产品|咖啡杯|饮品|饮料|奶茶杯|啤酒|红酒|可乐|美食|菜品|料理|甜品|蛋糕|面包|冰淇淋|烤肉|圣代|水果|手办|公仔|盲盒摆件|文创|冰箱贴|护身符|product photography|commercial photography|still life|packaging|perfume|cosmetics|skincare|watch|jewelry|sneaker|food photography|dessert|beverage|figurine/i;
const RE_ARCH = /建筑|建筑摄影|室内设计|家装|客厅|卧室|厨房|书房|浴室|酒店大堂|展厅|博物馆|图书馆|教堂|寺庙|宫殿|神宫|廊桥|亭台楼阁|古建筑|现代建筑|摩天大楼|别墅|咖啡厅室内|餐厅室内|书店空间|空间设计|样板间|废弃旧屋|architecture|interior design|architectural|living room|bedroom interior|lobby|cathedral|museum|pavilion|building facade/i;
const RE_ARCH_STRICT = /建筑|建筑摄影|室内设计|空间设计|地标|神宫|宫殿|教堂|博物馆|architecture|interior design/i;
const RE_LANDSCAPE = /风景|风光|自然风光|山水|山脉|雪山|森林|草原|沙漠|海洋|海浪|海滩|湖泊|瀑布|峡谷|火山|岛屿|日出|日落|晚霞|星空|银河|极光|云海|樱花林|花海|梯田|田园|航拍|俯瞰城市|城市天际线|雨夜街道|雪景|秋景|春景|烟火表演|烟花|天空之城|landscape|scenery|nature|mountain|forest|ocean|sunset|sunrise|starry sky|aurora|waterfall|aerial view|cityscape/i;
const RE_LANDSCAPE_STRICT = /风景|风光|景观|山水|天际线|航拍|烟火表演|烟花|天空之城|landscape|scenery|cityscape/i;
const RE_EMOJI = /表情包|微信表情|贴纸|表情贴纸|emoji|sticker pack|meme/i;
const RE_LOGO = /\blogo\b|标志设计|商标|徽标|品牌标识|app图标|应用图标|\bicon\b|字效|字体设计|艺术字|书法|手写体|typography|lettering|calligraphy|monogram/i;
const RE_ANIMAL = /小猫|猫咪|黑猫|橘猫|布偶猫|小狗|柯基|柴犬|金毛|哈士奇|宠物|动物|熊猫|狐狸|兔子|小鸟|鲸鱼|狮子|老虎|骏马|恐龙|\bcat\b|kitten|\bdog\b|puppy|panda|fox|rabbit|bird|whale|wildlife|animal/i;
const RE_LIVE_UI = /直播画面|直播间|手机截图|朋友圈|聊天截图|app界面|网页ui|windows|macos|界面浏览|仪表盘|数据流可视化|dashboard|screenshot|ui design/i;

function classifyWork(title, tagsArr, prompt) {
  const tags = tagsArr.join(' ');
  const pHead = prompt.slice(0, 500);
  const titleTail = title.slice(-8);
  const titleHasHuman = RE_HUMAN_SUBJ.test(title) || RE_SEXY.test(title);
  const tagsHasHuman = RE_HUMAN_SUBJ.test(tags) || RE_SEXY.test(tags);
  const promptHasHuman = RE_HUMAN_PROMPT.test(pHead);
  const hasHuman = titleHasHuman || tagsHasHuman;

  if (RE_EMOJI.test(title) && !RE_POSTER.test(title)) return ['其他', '表情包'];
  if (RE_LIVE_UI.test(title)) return ['其他', '直播画面'];
  if (RE_LOGO.test(title) && !titleHasHuman && !RE_POSTER.test(title)) {
    return ['其他', /字体|字效|书法|手写|typography|lettering|calligraphy/i.test(title) ? '手写体' : 'logo'];
  }

  // 仅当标题或标签明确是修图/换装/换背景/修复/转绘任务时归入「修图编辑」
  if ((RE_EDIT_TITLE.test(title) || RE_EDIT_TITLE.test(tags)) && !RE_POSTER.test(title) && !/微观工匠|古董怀表/i.test(title)) {
    let sub = '图生图与换装';
    if (/修复|老照片|高清|去水印|去路人|手部|手指|上色|retouch|restore/i.test(title + ' ' + tags)) sub = '人像修图';
    else if (/换背景|场景融合|融图|跨图|replace background/i.test(title + ' ' + tags)) sub = '场景替换';
    else if (/转绘|风格转换|变成|化身|效果转换|turn this|transform/i.test(title + ' ' + tags)) sub = '风格转绘';
    return ['修图编辑', sub];
  }

  if (RE_POSTER.test(title)) {
    let sub = '创意海报';
    if (/九宫格|9宫格|16宫格|四宫格|拼贴|手账|接触表|分镜|collage|contact sheet/i.test(title)) sub = '9宫格';
    else if (/电影|movie/i.test(title)) sub = '电影封面';
    else if (/杂志|magazine/i.test(title)) sub = '艺术女性海报';
    else if (/信息图|图解|流程图|PPT|卡片|食谱|菜单|邮票|贺卡|infographic/i.test(title)) sub = '信息图与卡片';
    else if (/城市|旅行|旅游|city|travel/i.test(title)) sub = '城市海报';
    else if (/饮料|咖啡|奶茶|甜品|果汁|美食|茶/i.test(title)) sub = '饮料甜品海报';
    else if (/体育|足球|篮球|运动|马拉松/i.test(title)) sub = '体育海报';
    else if (/东方|新中式|水墨|国风|节气|古风/i.test(title)) sub = '东方文字海报';
    else if (/商业|广告|品牌|新品|宣传|电商/i.test(title)) sub = '商业海报';
    else if (hasHuman) sub = '文字+人物海报';
    return ['海报设计', sub];
  }

  if (RE_GAME.test(title)) {
    let sub = '游戏';
    if (/原神|genshin/i.test(title + ' ' + pHead)) sub = '原神';
    else if (/英雄联盟|league of legends/i.test(title + ' ' + pHead)) sub = '英雄联盟';
    else if (/高达|gundam|机甲/i.test(title + ' ' + pHead)) sub = '高达';
    else if (/卡牌|塔罗|card/i.test(title + ' ' + pHead)) sub = '卡牌栅格';
    return ['游戏', sub];
  }

  const score = {
    '人像写真': 0, '性感写真': 0, '随手拍': 0, '动漫二次元': 0,
    '插画艺术': 0, '海报设计': 0, '产品电商': 0, '车辆机械': 0,
    '游戏': 0, '建筑空间': 0, '自然风景': 0, '其他': 0,
  };
  const add = (cat, condTitle, condTail, condTags, condPrompt) => {
    if (condTail) score[cat] += 6;
    if (condTitle) score[cat] += 4;
    if (condTags) score[cat] += 2.5;
    if (condPrompt) score[cat] += 1;
  };

  add('人像写真', RE_HUMAN_SUBJ.test(title), RE_HUMAN_SUBJ.test(titleTail), RE_HUMAN_SUBJ.test(tags), promptHasHuman || RE_HUMAN_SUBJ.test(pHead));
  add('性感写真', RE_SEXY.test(title), RE_SEXY.test(titleTail), RE_SEXY.test(tags), RE_SEXY.test(pHead));
  add('随手拍', RE_SNAPSHOT.test(title), RE_SNAPSHOT.test(titleTail), RE_SNAPSHOT.test(tags), RE_SNAPSHOT.test(pHead));
  add('动漫二次元', RE_ANIME.test(title), RE_ANIME.test(titleTail), RE_ANIME.test(tags), RE_ANIME.test(pHead));
  add('插画艺术', RE_ILLUST.test(title), RE_ILLUST.test(titleTail), RE_ILLUST.test(tags), RE_ILLUST.test(pHead));
  add('海报设计', RE_POSTER.test(title), RE_POSTER.test(titleTail), RE_POSTER.test(tags), RE_POSTER.test(pHead));
  add('产品电商', RE_PRODUCT.test(title), RE_PRODUCT.test(titleTail), RE_PRODUCT.test(tags), RE_PRODUCT.test(pHead));
  add('车辆机械', RE_VEHICLE.test(title), RE_VEHICLE.test(titleTail), RE_VEHICLE.test(tags), RE_VEHICLE.test(pHead));
  add('游戏', RE_GAME.test(title), RE_GAME.test(titleTail), RE_GAME.test(tags), RE_GAME.test(pHead));
  // 标题里有人物主体时，防止「浴室/客厅/海滩/沙漠」等场景背景词抢占建筑/风景分
  add('建筑空间', RE_ARCH.test(title), !titleHasHuman && RE_ARCH.test(titleTail), RE_ARCH.test(tags), RE_ARCH.test(pHead));
  add('自然风景', RE_LANDSCAPE.test(title), !titleHasHuman && RE_LANDSCAPE.test(titleTail), RE_LANDSCAPE.test(tags), RE_LANDSCAPE.test(pHead));
  add('其他', RE_ANIMAL.test(title), !titleHasHuman && RE_ANIMAL.test(titleTail), RE_ANIMAL.test(tags), RE_ANIMAL.test(pHead));

  if (titleHasHuman) {
    if (!RE_PRODUCT.test(titleTail)) score['产品电商'] *= 0.22;
    if (!RE_LANDSCAPE_STRICT.test(titleTail)) score['自然风景'] *= 0.18;
    if (!RE_ARCH_STRICT.test(titleTail)) score['建筑空间'] *= 0.18;
    if (!RE_VEHICLE.test(titleTail)) score['车辆机械'] *= 0.35;
    if (!RE_ANIMAL.test(titleTail)) score['其他'] *= 0.25;
  } else if (promptHasHuman && score['产品电商'] < 4 && score['建筑空间'] < 4 && score['自然风景'] < 4 && score['插画艺术'] < 4 && score['动漫二次元'] < 4) {
    score['人像写真'] += 2.2;
  }
  if (score['性感写真'] >= 4 && !RE_ANIME.test(title)) score['性感写真'] += 5;
  if (RE_SNAPSHOT.test(title) && score['性感写真'] < 4 && score['动漫二次元'] < 4) score['随手拍'] += 4.5;
  if (RE_ANIME.test(title)) score['动漫二次元'] += 5.5;
  if (RE_ILLUST.test(title) && !/写实摄影|写真|人像摄影|实拍/i.test(title) && !RE_ANIME.test(title)) score['插画艺术'] += 3.5;

  let bestCat = '其他', bestScore = 0;
  for (const [cat, sc] of Object.entries(score)) {
    if (sc > bestScore) { bestScore = sc; bestCat = cat; }
  }
  if (bestScore < 1.5) return ['其他', '其他/未归类'];

  const allText = title + ' ' + tags + ' ' + pHead.slice(0, 200);
  if (bestCat === '人像写真') {
    if (/古风|汉服|旗袍|新中式|仙侠/i.test(allText)) return ['人像写真', '古风女生'];
    if (/情侣|双人|婚纱|婚礼|couple/i.test(allText)) return ['人像写真', '情侣合照'];
    if (/多人|合照|合影|闺蜜|聚会|全家/i.test(allText)) return ['人像写真', '多人合照'];
    if (/证件照|简历照|工牌/i.test(allText)) return ['人像写真', '证件照'];
    if (/男性|男士|男人|男孩|帅哥|男模|绅士|型男|潮男|\bman\b|\bboy\b/i.test(title + ' ' + tags) && !/女|少女|女士|girl|woman/i.test(title)) return ['人像写真', '男性'];
    if (/杂志|大片|高定|奢华|editorial|vogue|fashion/i.test(allText)) return ['人像写真', '高端女性杂志'];
    if (/cos|cosplay|二次元真人/i.test(allText)) return ['人像写真', '真人日漫'];
    if (/时尚|穿搭|街拍|造型/i.test(allText)) return ['人像写真', '时尚人像'];
    return ['人像写真', '纯人物摄影'];
  }
  if (bestCat === '性感写真') {
    if (/二次元|动漫|anime/i.test(allText)) return ['性感写真', '二次元大凶美女'];
    if (/古风|汉服|旗袍/i.test(allText)) return ['性感写真', '古风大凶美女'];
    if (/丰满|酥胸|深V|低胸|比基尼|bikini/i.test(allText)) return ['性感写真', '大凶美女'];
    return ['性感写真', '不漏诱惑'];
  }
  if (bestCat === '随手拍') return ['随手拍', '随手拍'];
  if (bestCat === '动漫二次元') {
    if (/三视图|设定|角色板|character sheet/i.test(allText)) return ['动漫二次元', '角色板or三视图'];
    if (/q版|可爱|萌|chibi|cute/i.test(allText)) return ['动漫二次元', '可爱动漫'];
    if (/复古|90年代|80年代|赛璐璐|ova|retro/i.test(allText)) return ['动漫二次元', '复古动漫'];
    return ['动漫二次元', '动漫插画'];
  }
  if (bestCat === '插画艺术') {
    if (/微缩|等距|盲盒|粘土|毛毡|3d|立体|isometric|miniature|clay|diorama/i.test(allText)) return ['插画艺术', '3D微缩与盲盒'];
    if (/水彩|油画|水粉|厚涂|watercolor|oil|gouache/i.test(allText)) return ['插画艺术', '油画or水彩'];
    if (/剪纸|折纸|纸艺|paper/i.test(allText)) return ['插画艺术', '手工剪纸'];
    if (/涂鸦|doodle|graffiti/i.test(allText)) return ['插画艺术', '涂鸦画'];
    if (/水墨|国画|工笔|中国古代|古风/i.test(allText)) return ['插画艺术', '中国古代'];
    if (/漫画|四格|comic/i.test(allText)) return ['插画艺术', '漫画'];
    if (/超现实|梦核|抽象|surreal/i.test(allText)) return ['插画艺术', '超现实艺术'];
    if (/手绘|标注|素描|线稿|sketch/i.test(allText)) return ['插画艺术', '手绘标注'];
    return ['插画艺术', '治愈风格'];
  }
  if (bestCat === '海报设计') return ['海报设计', '创意海报'];
  if (bestCat === '产品电商') {
    if (/美食|咖啡|奶茶|饮品|甜品|蛋糕|料理|菜|面包|酒|茶|烤肉|圣代|可乐|food|coffee|drink|dessert/i.test(allText)) return ['产品电商', '美食产品海报'];
    if (/香水|口红|护肤|精华|美妆|珠宝|首饰|包|perfume|cosmetic|jewelry/i.test(allText)) return ['产品电商', '女性产品海报'];
    if (/手机|耳机|音箱|手表|相机|数码|科技|3c|watch|headphone/i.test(allText)) return ['产品电商', '电子产品海报'];
    if (/手办|盲盒|公仔|玩偶|模型|摆件|figurine|toy/i.test(allText)) return ['产品电商', '手办与周边'];
    return ['产品电商', '商品与静物'];
  }
  if (bestCat === '车辆机械') {
    if (/拆解|剖面|爆炸图|exploded/i.test(allText)) return ['车辆机械', '汽车拆解'];
    if (/3d|渲染|机甲|飞船|引擎/i.test(allText)) return ['车辆机械', '3D'];
    return ['车辆机械', '车'];
  }
  if (bestCat === '游戏') return ['游戏', '游戏'];
  if (bestCat === '建筑空间') return ['建筑空间', '建筑or空间'];
  if (bestCat === '自然风景') {
    if (/城市|街道|夜景|霓虹|天际线|桥|地铁|city|street|urban/i.test(allText)) return ['自然风景', '城市夜景'];
    if (/奇幻|仙境|科幻|外星|赛博|天空之城|fantasy|sci-fi/i.test(allText)) return ['自然风景', '奇幻景观'];
    return ['自然风景', '自然风光'];
  }
  if (RE_ANIMAL.test(allText)) return ['其他', '动物'];
  return ['其他', '其他/未归类'];
}

function formatDate(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

// 3) 刷新本地热点封面缓存
fs.rmSync(localCoverOut, { recursive: true, force: true });
fs.mkdirSync(localCoverOut, { recursive: true });
const localCovers = new Map();
for (const item of manifest.items) {
  if (!item.lc) continue;
  const sourceFile = path.join(mediaDir, path.basename(item.lc));
  if (!fs.existsSync(sourceFile)) continue;
  const filename = path.basename(item.lc);
  fs.copyFileSync(sourceFile, path.join(localCoverOut, filename));
  localCovers.set(Number(item.i), 'images/opennana/' + filename);
}

// 4) 清洗、去重、重分类
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
const origPromptSet = new Set(originalWorks.map((w) => norm(w.prompt).slice(0, 140)).filter(Boolean));
const seenOpen = new Set();
const imported = [];
let dupOrig = 0, dupSelf = 0, junkShort = 0;

for (const item of manifest.items) {
  const detail = detailById.get(Number(item.i));
  if (!detail) continue;
  const promptParts = Array.isArray(detail.p) ? detail.p : [];
  const zh = promptParts.find((part) => part[0] === 'zh' && String(part[2] || '').trim());
  const en = promptParts.find((part) => part[0] === 'en' && String(part[2] || '').trim());
  const primary = String((zh && zh[2]) || (en && en[2]) || (promptParts[0] && promptParts[0][2]) || '').trim();
  if (primary.length < 15 || /^["""''\s\p{Emoji}\p{P}]+$/u.test(primary)) { junkShort += 1; continue; }
  const dedupKey = norm(primary).slice(0, 140);
  if (origPromptSet.has(dedupKey)) { dupOrig += 1; continue; }
  if (seenOpen.has(dedupKey)) { dupSelf += 1; continue; }
  seenOpen.add(dedupKey);

  const tags = Array.isArray(detail.g) ? detail.g : (Array.isArray(item.g) ? item.g : []);
  const title = String(item.t || detail.t || ('OpenNana 提示词 #' + item.i)).trim();
  const [category, subcategory] = classifyWork(title, tags, primary);
  const rawModel = item.m && item.m !== '未标注' ? String(item.m).trim() : '';
  const model = rawModel.replace(/^Seedream\b/i, 'SeeDream');
  const remoteThumb = /^https?:\/\//i.test(item.c) ? item.c : 'https://img.opennana.com/' + String(item.c || '').replace(/^\/+/, '');
  const remoteImage = (Array.isArray(detail.im) && detail.im[0]) || remoteThumb;

  const entry = {
    id: 'on-' + item.i,
    seq: originalWorks.length + imported.length + 1,
    title,
    category,
    subcategory,
    width: 0,
    height: 0,
    prompt: primary,
    image: remoteImage,
    thumb: localCovers.get(Number(item.i)) || remoteThumb,
    source: SOURCE,
    sourceName: 'OpenNana',
    sourceUrl: SOURCE_PAGE + encodeURIComponent(item.s),
  };
  if (model) entry.model = model;
  const dateStr = formatDate(item.tm);
  if (dateStr) entry.date = dateStr;
  if (Number(item.l) > 0) entry.likes = Number(item.l);
  if (tags.length) entry.tags = tags;
  const kw = [model, ...tags].filter(Boolean).join(' ');
  if (kw) entry.keywords = kw;
  imported.push(entry);
}

// 5) 写回纯净原库 data/works.json，并将 OpenNana 拆成 4 个分片写入 data/opennana/
fs.writeFileSync(worksPath, JSON.stringify(originalWorks, null, 2) + '\n');

fs.rmSync(opennanaDir, { recursive: true, force: true });
fs.mkdirSync(opennanaDir, { recursive: true });
const partIndex = [];
const partCount = Math.ceil(imported.length / PART_SIZE);
for (let p = 0; p < partCount; p += 1) {
  const slice = imported.slice(p * PART_SIZE, (p + 1) * PART_SIZE);
  const file = 'part-' + (p + 1) + '.json';
  fs.writeFileSync(path.join(opennanaDir, file), JSON.stringify(slice) + '\n');
  partIndex.push({ file, count: slice.length, startSeq: slice[0].seq, endSeq: slice[slice.length - 1].seq });
}
fs.writeFileSync(path.join(opennanaDir, 'index.json'), JSON.stringify({ total: imported.length, parts: partIndex }, null, 2) + '\n');

// 清理旧的 49MB 巨型单文件 data/by-category/opennana.json
const oldOpenCatFile = path.join(ROOT, 'data', 'by-category', 'opennana.json');
if (fs.existsSync(oldOpenCatFile)) fs.unlinkSync(oldOpenCatFile);

// 6) 生成统一 14 大类 data/categories.json（按总量从大到小排，保持画风图鉴与新分类整齐）
const allWorks = originalWorks.concat(imported);
const CAT_ORDER = [
  '人像写真', '海报设计', '动漫二次元', '随手拍', '插画艺术',
  '性感写真', '产品电商', '自然风景', '建筑空间', '车辆机械',
  '修图编辑', '游戏', '画风图鉴', '其他',
];
const catAcc = new Map();
for (const name of CAT_ORDER) {
  catAcc.set(name, {
    name,
    count: 0,
    curatedCount: 0,
    subMap: new Map(),
    description: origCatMap.get(name) || NEW_CAT_DESCRIPTIONS[name] || '',
  });
}
for (const w of allWorks) {
  let c = catAcc.get(w.category);
  if (!c) {
    c = { name: w.category, count: 0, curatedCount: 0, subMap: new Map(), description: '' };
    catAcc.set(w.category, c);
  }
  c.count += 1;
  if (w.source !== SOURCE) c.curatedCount += 1;
  c.subMap.set(w.subcategory, (c.subMap.get(w.subcategory) || 0) + 1);
}
const unifiedCategories = [];
for (const c of catAcc.values()) {
  if (!c.count) continue;
  const subs = Array.from(c.subMap, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));
  unifiedCategories.push({
    name: c.name,
    count: c.count,
    curatedCount: c.curatedCount,
    subcategories: subs,
    description: c.description,
  });
}
fs.writeFileSync(categoriesPath, JSON.stringify({ total: allWorks.length, curatedTotal: originalWorks.length, opennanaTotal: imported.length, categories: unifiedCategories }, null, 1) + '\n');

// 7) 更新 data/summary.json、data/catalog.csv、data/index.md
const categoryCounts = {};
let withPrompt = 0;
let promptChars = 0;
for (const work of allWorks) {
  categoryCounts[work.category] = (categoryCounts[work.category] || 0) + 1;
  if (work.prompt && work.prompt.trim()) {
    withPrompt += 1;
    promptChars += work.prompt.length;
  }
}
const nextSummary = {
  total: allWorks.length,
  curatedTotal: originalWorks.length,
  opennanaTotal: imported.length,
  withPrompt,
  promptChars,
  categories: categoryCounts,
  subcategories: unifiedCategories.reduce((sum, c) => sum + c.subcategories.length, 0),
  images: {
    main: originalWorks.length,
    thumbs: originalWorks.length,
    extra: previousSummary.images.extra,
    extraThumbs: previousSummary.images.extraThumbs,
    extraMissing: previousSummary.images.extraMissing,
    remoteMain: imported.length,
    remoteThumbs: imported.length,
    importedLocalCovers: localCovers.size,
  },
};
fs.writeFileSync(summaryPath, JSON.stringify(nextSummary, null, 1) + '\n');

function csv(value) {
  const text = value === undefined || value === null ? '' : String(value);
  return '"' + text.replace(/"/g, '""') + '"';
}
const catalogLines = ['id,seq,title,category,subcategory,width,height,image,thumb,prompt_chars,model,date,likes,source'];
for (const work of allWorks) {
  catalogLines.push([
    csv(work.id), csv(work.seq), csv(work.title), csv(work.category), csv(work.subcategory),
    csv(work.width || ''), csv(work.height || ''), csv(work.image), csv(work.thumb),
    csv(String(work.prompt || '').length), csv(work.model || ''), csv(work.date || ''),
    csv(work.likes === undefined ? '' : work.likes), csv(work.source || 'curated'),
  ].join(','));
}
fs.writeFileSync(catalogPath, catalogLines.join('\n') + '\n');

const indexLines = [
  '# 作品目录（共 ' + allWorks.length + ' 条：精选原库 ' + originalWorks.length + ' + OpenNana ' + imported.length + '）',
  '',
  '| # | id | 标题 | 分类 | 小类 | 来源 |',
  '|---|---|---|---|---|---|',
];
for (const work of allWorks) {
  const title = String(work.title || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  indexLines.push('| ' + work.seq + ' | ' + work.id + ' | ' + title + ' | ' + work.category + ' | ' + work.subcategory + ' | ' + (work.sourceName || '精选') + ' |');
}
fs.writeFileSync(indexMdPath, indexLines.join('\n') + '\n');

console.log('Done! Total:', allWorks.length, '(curated:', originalWorks.length, '+ OpenNana:', imported.length, ')');
console.log('Removed:', { dupOrig, dupSelf, junkShort }, '| Local covers:', localCovers.size);
console.log('Unified categories:', unifiedCategories.map((c) => c.name + ' ' + c.count).join(' · '));
