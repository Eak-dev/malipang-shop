import type {ContinuousSheetsReadPolicy} from './client';

export type ScopedCancellationDispatch={
  authorize:(...evidence:D1PreparedStatement[])=>Promise<boolean>;
  paused:()=>Promise<boolean>;
  guards:()=>readonly D1PreparedStatement[];
  reserve?:()=>readonly D1PreparedStatement[];
  policy:ContinuousSheetsReadPolicy;
  accepted:()=>Promise<void>;
};
