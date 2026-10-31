'use strict';

const DEFAULT_STATE = {
  format: 'qbank-dormitory-state-1',
  rotation: 71,
  roster: [
    { serial: 1, side: '右', bed: 1, name: '尹正洋', area: '小室卫生', note: '' },
    { serial: 2, side: '右', bed: 2, name: '令星煜', area: '卫生间1（主负责人）', note: '主负责人负责检查公共区域卫生，记录检查结果并汇报' },
    { serial: 3, side: '右', bed: 3, name: '左文涵', area: '小室卫生', note: '' },
    { serial: 4, side: '右', bed: 4, name: '韩皓', area: '卫生间2（副负责人）', note: '副负责人负责检查各小室卫生，记录检查结果并汇报' },
    { serial: 5, side: '中1', bed: 1, name: '吴承羽', area: '小室卫生', note: '' },
    { serial: 6, side: '中1', bed: 2, name: '张屹鹤', area: '洗手池镜子', note: '水池上方的私人物品清理至水池左下方' },
    { serial: 7, side: '中1', bed: 3, name: '方霄', area: '小室卫生', note: '' },
    { serial: 8, side: '中1', bed: 4, name: '张锦华', area: '洗澡间', note: '将所有洗澡间的私人物品清理至水池左下方' },
    { serial: 9, side: '中2', bed: 1, name: '吴宇康', area: '小室卫生', note: '' },
    { serial: 10, side: '中2', bed: 2, name: '李籽宣', area: '水池下方地面', note: '' },
    { serial: 11, side: '左', bed: 1, name: '崔鸣阳', area: '小室卫生', note: '' },
    { serial: 12, side: '左', bed: 1, name: '郭鸿利', area: '公共走廊', note: '' },
    { serial: 13, side: '左', bed: 2, name: '周阳哲', area: '小室卫生', note: '' },
    { serial: 14, side: '左', bed: 4, name: '马博凡', area: '公共区域垃圾倾倒及垃圾桶袋', note: '要在新一周卫生间垃圾桶上套袋' },
  ],
  tasks: [
    { id: 1, area: '卫生间1（主负责人）', description: '主负责人负责卫生间1及卫生检查公共区域卫生' },
    { id: 2, area: '卫生间2（副负责人）', description: '副负责人负责卫生间2及检查各小室卫生' },
    { id: 3, area: '洗手池镜子', description: '水池上方的私人物品清理至水池左下方，擦干镜子和洗手池' },
    { id: 4, area: '洗澡间', description: '将所有洗澡间的私人物品清理至水池左下方同时刷干净地面及四周墙壁和门' },
    { id: 5, area: '水池下方地面', description: '拖干净地面' },
    { id: 6, area: '公共走廊', description: '进行清扫和拖地' },
    { id: 7, area: '公共区域垃圾倾倒及垃圾桶袋', description: '要在新一周卫生间垃圾桶上套袋' },
  ],
};

function cloneDefaultState() {
  return JSON.parse(JSON.stringify(DEFAULT_STATE));
}

module.exports = { DEFAULT_STATE, cloneDefaultState };
