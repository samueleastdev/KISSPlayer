import { SimpleIntervalStrategy } from './SimpleIntervalStrategy';
import { LowBufferStrategy } from './LowBufferStrategy';

export const BufferStrategies = {
  interval: SimpleIntervalStrategy,
  lowbuffer: LowBufferStrategy,
};
