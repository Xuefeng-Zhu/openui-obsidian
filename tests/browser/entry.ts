import { mountRenderer } from "../render-helper";

Object.assign(globalThis, { mountOpenUI: mountRenderer });
