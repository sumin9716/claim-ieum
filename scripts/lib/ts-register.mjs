// ts-hooks.mjs 를 건다 (node --import 로 부른다)
import { register } from "node:module";

register(new URL("./ts-hooks.mjs", import.meta.url));
