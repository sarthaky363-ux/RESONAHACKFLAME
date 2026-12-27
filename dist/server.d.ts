import { type IncomingMessage, type ServerResponse } from "node:http";
export declare function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void>;
export default handleRequest;
