import { handler } from "@/lib/http";
import { detect } from "@/lib/service";

export const GET = handler((ctx) => detect(ctx.subject.id));
