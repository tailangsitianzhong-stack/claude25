/**
 * 瑞都 (大都会) のステージ。潮見と同じ仕組み (TownStage・TownScene) で、配置だけ CITY_DEF から作る。
 * 瑞都を選んだ時・瑞都へ移動した時だけ 読み込む (潮見だけで遊ぶ時の 読み込みを増やさない)
 */
import { TownStage } from '../town/index';
import { CITY_DEF } from './def';

export function createCity() { return new TownStage(CITY_DEF); }
