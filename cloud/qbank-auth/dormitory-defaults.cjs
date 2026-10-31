'use strict';

const DEFAULT_STATE = {
  format: 'qbank-dormitory-state-1',
  rotation: 71,
  roster: [
    { serial: 1, side: '右', bed: 1, name: '尹正洋', area: '小室卫生检查', note: '' },
    { serial: 2, side: '右', bed: 2, name: '令星煜', area: '卫生间 1（主责）', note: '清洁卫生间 1，并负责公共区域卫生巡检' },
    { serial: 3, side: '右', bed: 3, name: '左文涵', area: '小室卫生检查', note: '' },
    { serial: 4, side: '右', bed: 4, name: '韩皓', area: '卫生间 2（协作）', note: '清洁卫生间 2，并检查各小室的卫生情况' },
    { serial: 5, side: '中1', bed: 1, name: '吴承羽', area: '小室卫生检查', note: '' },
    { serial: 6, side: '中1', bed: 2, name: '张屹鹤', area: '洗手池与镜面', note: '整理池边物品并归置到指定位置，擦净镜面与洗手池' },
    { serial: 7, side: '中1', bed: 3, name: '方霄', area: '小室卫生检查', note: '' },
    { serial: 8, side: '中1', bed: 4, name: '张锦华', area: '淋浴间', note: '整理淋浴间物品，刷洗地面、墙面和门面' },
    { serial: 9, side: '中2', bed: 1, name: '吴宇康', area: '小室卫生检查', note: '' },
    { serial: 10, side: '中2', bed: 2, name: '李籽宣', area: '洗手池下方地面', note: '清扫并拖净洗手池下方地面，保持干燥无积水' },
    { serial: 11, side: '左', bed: 1, name: '崔鸣阳', area: '小室卫生检查', note: '' },
    { serial: 12, side: '左', bed: 2, name: '郭鸿利', area: '公共走廊', note: '清扫并拖净公共走廊，保持通道整洁' },
    { serial: 13, side: '左', bed: 3, name: '周阳哲', area: '小室卫生检查', note: '' },
    { serial: 14, side: '左', bed: 4, name: '马博凡', area: '公共垃圾与垃圾袋', note: '倾倒公共垃圾，更换垃圾袋，并检查卫生间垃圾桶是否套袋' },
  ],
  tasks: [
    { id: 1, area: '卫生间 1（主责）', description: '清洁卫生间 1，并负责公共区域卫生巡检' },
    { id: 2, area: '卫生间 2（协作）', description: '清洁卫生间 2，并检查各小室的卫生情况' },
    { id: 3, area: '洗手池与镜面', description: '整理池边物品并归置到指定位置，擦净镜面与洗手池' },
    { id: 4, area: '淋浴间', description: '整理淋浴间物品，刷洗地面、墙面和门面' },
    { id: 5, area: '洗手池下方地面', description: '清扫并拖净洗手池下方地面，保持干燥无积水' },
    { id: 6, area: '公共走廊', description: '清扫并拖净公共走廊，保持通道整洁' },
    { id: 7, area: '公共垃圾与垃圾袋', description: '倾倒公共垃圾，更换垃圾袋，并检查卫生间垃圾桶是否套袋' },
  ],
};

function cloneDefaultState() {
  return JSON.parse(JSON.stringify(DEFAULT_STATE));
}

module.exports = { DEFAULT_STATE, cloneDefaultState };
