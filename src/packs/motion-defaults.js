// 动效参数的默认值（= 卡通夸张版）。动效包（src/packs/motion/<id>/motion.json）只需要写想改的那几项，
// 没写的都用这里的值。每一项的含义见 docs/MOTION.md。
//
// 这个文件同时被主窗口和倒纸屑窗口（pour.html）使用，不要在这里引用 DOM / localStorage。

export const DEFAULT_MOTION = {
  // 进纸
  feed: {
    speed: 1, // 进纸速度倍数：2 = 快一倍
  },

  // 机身
  machine: {
    slide: 380, // 从屏幕边滑出 / 收回（ms）
    rumble: 1, // 碎纸时机身震动幅度倍数，0 = 不震
    drawerIn: 460, // 纸屑仓抽屉推出（ms）
    drawerOut: 420, // 抽屉收回（ms）
    drawerDelay: 220, // 抽屉收回前停一下（ms）
  },

  // 满仓卡纸
  jam: {
    depth: 36, // 纸咬进去多深就卡住（px）
    bite: 240, // 咬进去用多久（ms）
    shake: 620, // 卡住后猛抖多久（ms）
    kick: 560, // 整机“一顿”的时长（ms）
  },

  // 纸屑在仓里落下、堆起来
  shred: {
    gravity: 580, // 重力
    fall: 1, // 下落速度倍数（终端速度）：小于 1 飘得更慢
    sway: 1, // 左右飘的幅度倍数
    flutter: 1, // 来回翻折的频率倍数
    dust: 0.38, // 每根纸条抖落细纸屑的概率（0–1）
    settle: 0.26, // 落到纸堆上到趴稳用多久（秒）
    bounce: 1, // 落地回弹强度，0 = 不弹
    jiggle: 1, // 纸堆被碰到时的晃动幅度倍数
  },

  // 倒纸屑时的废纸篓
  trash: {
    grow: 1.62, // 吸纸时放大到几倍
    belly: 0.18, // 吃满时再胖多少
    crouch: 0.085, // 弹起前先蹲多久（秒），0 = 不蹲
    crouchScale: 0.8, // 蹲下时缩到多大
    crouchSquash: 0.2, // 蹲下时压扁多少
    popSpring: [190, 10.5], // 放大的弹簧 [刚度, 阻尼]：刚度大 = 快，阻尼小 = 晃得多
    squashSpring: [380, 9], // 压扁 / 回弹的弹簧
    leanSpring: [140, 6.5], // 歪头的弹簧
    jumpSpring: [240, 9.5], // 跳起的弹簧
    lean: 0.45, // 歪头朝向碎纸机的程度（0–1）
    leanMax: 0.26, // 最多歪多少（弧度）
    maxScale: 2.05, // 放大上限
    biteSquash: 0.85, // 每吞一口压扁的力度
    biteSwell: 0.22, // 每吞一口鼓一下的力度
    biteWobble: 0.7, // 每吞一口晃一下的力度
    gulpSquash: 6.5, // 最后一大口压扁的力度
    gulpJump: 330, // 最后一大口往上跳的力度，0 = 不跳
    gulpSpin: 2.4, // 最后一大口甩头的力度
    burp: 7, // 打嗝喷出几片碎屑，0 = 不打嗝
    hold: 0.16, // 吞完鼓着腮帮子停多久（秒）
    holdPuff: 1.08, // 鼓腮帮子时再大多少
    shrinkSpring: [150, 8.5], // 缩回原样的弹簧
  },

  // 纸屑被吸走
  suck: {
    spill: 1, // 出仓节奏倍数：大于 1 = 慢慢一片片出去
    shake: 3.4, // 出仓前在仓里抖的幅度（px）
    kick: [260, 460], // 被拔出仓时的初速度范围
    speed: 900, // 吸力起始速度
    accel: 5200, // 吸力越来越强的加速度
    grip: 1, // 拐弯冲向桶口的力度倍数
    swirl: 1, // 靠近桶口时打旋的程度倍数，0 = 不旋
    stretch: 1, // 高速时拉长的程度倍数，0 = 不拉长
    trails: true, // 高速时拖残影
    wind: 75, // 每秒生成几缕气流线，0 = 没有气流线
  },
};

function isObj(v) {
  return v && typeof v === "object" && !Array.isArray(v);
}

// 动效包 + 默认值 → 完整参数
export function mergeMotion(pack) {
  const out = {};
  for (const [group, defs] of Object.entries(DEFAULT_MOTION)) {
    const over = isObj(pack?.[group]) ? pack[group] : {};
    out[group] = { ...defs };
    for (const [k, v] of Object.entries(over)) {
      if (!(k in defs)) continue; // 不认识的参数直接忽略
      const d = defs[k];
      if (Array.isArray(d)) {
        if (Array.isArray(v) && v.length === d.length && v.every((x) => Number.isFinite(+x))) out[group][k] = v.map(Number);
      } else if (typeof d === "boolean") {
        out[group][k] = !!v;
      } else if (Number.isFinite(+v)) {
        out[group][k] = +v;
      }
    }
  }
  return out;
}
