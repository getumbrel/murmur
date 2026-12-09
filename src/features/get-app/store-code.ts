import { APP_STORE_LINKS, type AppStore } from '@shared/native-app'
import { layout } from '@/features/anywhere/code-art'

/**
 * The code to the store is drawn as Add a device's is (features/anywhere/code-art.ts), on the same paper at the same
 * size, so the step from one to the other is the same tile. A store link is shorter (version 5, 37 modules across), so
 * its cleared middle is two modules smaller each way: about the same share of the code as Add a device's clears of
 * its own, well within what error correction can spare (store-code.test.ts reads both).
 */
export const STORE_HOLE = { w: 13, h: 9 }

export const storeArt = (store: AppStore) => layout(APP_STORE_LINKS[store], { hole: STORE_HOLE })
