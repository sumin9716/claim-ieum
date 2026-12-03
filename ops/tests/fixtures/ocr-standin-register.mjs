// node --import 로 부른다 (scripts/lib/ts-register.mjs 다음에)
import { register } from "node:module";

register(new URL("./ocr-standin-hooks.mjs", import.meta.url));
