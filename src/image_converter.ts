import path from 'path-browserify';
import log from "loglevel"
import BetterLock from "better-lock";
import { request } from "./api"
import { fetchSyncPost } from "siyuan";
import { KramdownImageReplacer } from './utils/kramdownUtils';
import { getFileExtension, replaceFileExtension, isLocalURL } from "./utils/utils";


// 编译期让vite识别 worker
if (import.meta.env.DEV || import.meta.env.BUILD) new Worker(new URL("magick-worker.js", import.meta.url), { type: 'module' });


type ImageConvertParameter = {
    format: string;
    quality: number;
}
type Task = {
    image_url: string;
    succ_callback: (old_image_url: string, new_image_url: string) => void;
    fail_callback?: (old_image_url: string) => void;
}
enum TaskValidStatus {
    VALID = "valid",
    INVALID = "invalid",
    COMPLETE = "complete"
}

export class ImageConverter {
    private worker_pool: Array<Worker>;
    private available_workers: Array<number>;
    private convert_task_queue: Array<Task> = [];
    private mdimage_replacer: KramdownImageReplacer;
    private block_lock: InstanceType<typeof BetterLock>;

    constructor(private image_param: ImageConvertParameter, private max_workers: number) {
        this.worker_pool = new Array<Worker>(max_workers);
        this.available_workers = Array.from({ length: this.max_workers }, (_, i) => i);
        this.mdimage_replacer = new KramdownImageReplacer();
        this.block_lock = new BetterLock()
    }
    
    public get imageParam(): ImageConvertParameter {
        return this.image_param;
    }

    public set imageParam(value: ImageConvertParameter) {
        this.image_param = value;
    }


    public createTask(img_urls: Array<Task>) {
        this.convert_task_queue.push(...img_urls);

        this.executeTasks();

    }
    private async executeTasks() {
        for (let i = 0; i < Math.min(this.convert_task_queue.length, this.available_workers.length); i++) {
            this.executeTask();
        }
    }


    private async executeTask() {
        log.info("任务队列包含任务数:", this.convert_task_queue.length, "空闲Worker数:", this.available_workers.length);
        if (this.convert_task_queue.length === 0 || this.available_workers.length === 0)
            return;

        let task = null;
        let flag = TaskValidStatus.INVALID;
        while (true) {
            task = this.convert_task_queue.shift()!;
            flag = await this.check_task_valid(task);
            if (flag === TaskValidStatus.INVALID && task.fail_callback) {
                task.fail_callback(task.image_url);
            }
            if (flag !== TaskValidStatus.INVALID || this.convert_task_queue.length === 0) {
                break;
            }
            log.info(`Task Check Result: ${flag}`, task)
        }
        log.info(`Task Check Result: ${flag}`, task)

        const new_image_url = replaceFileExtension(task.image_url, this.image_param.format);


        if (flag === TaskValidStatus.COMPLETE) {

            // task.new_image_url = new_image_url;
            task.succ_callback(task.image_url, new_image_url);
            this.executeTasks();
            return;
        } else if (flag !== TaskValidStatus.VALID)
            return;

        const worker_id = this.available_workers.pop()!;

        if (this.worker_pool[worker_id] == null) {
            this.worker_pool[worker_id] = this.create_worker();
        }


        const image_buffer = await fetch(task.image_url).then(response => {
            if (!response.ok) {
                log.warn("获取图片buffer失败", response.status);
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            return response.arrayBuffer();
        });
        log.info(`ImagBuffer is ok.`, task)
        this.worker_pool[worker_id].postMessage({ "image_buffer": image_buffer, "image_param": this.image_param, "worker_id": worker_id });

        this.worker_pool[worker_id].onmessage = (e: MessageEvent) => {
            const data = e.data;
            if (data.status === "success") {
                log.info(`Image format convert success.`, task);

                const new_image_buffer = data.image_out_buffer;
                const formData = new FormData();
                formData.append("path", path.join("data", new_image_url));
                formData.append("file", new Blob([new_image_buffer], { type: `image/${this.image_param.format}` }));

                fetchSyncPost("/api/file/putFile", formData).then((resp) => {
                    if (resp.code === 0) {
                        // task.new_image_url = new_image_url;
                        // this.executeUpdateTask(task);
                        task.succ_callback(task.image_url, new_image_url);
                        log.info(`New image upload success.`, task);
                    }
                });
            } else {
                if (task.fail_callback)
                    task.fail_callback(task.image_url);
                log.warn(`Image format conversion failed.`, task);
            }

            this.available_workers.push(worker_id);
            this.executeTasks();
        }
    }
    private async check_task_valid(task: Task) {
        const image_url = task.image_url
        const resp1 = await fetchSyncPost("/api/asset/statAsset", { "path": image_url });
        if (resp1.code !== 0) {
            // 原始图片不存在
            return TaskValidStatus.INVALID;
        }
        const img_ext_name = getFileExtension(image_url).toLowerCase()
        if (img_ext_name === this.image_param.format) {
            // 图片格式转换前后相同, 任务不应该被执行
            return TaskValidStatus.INVALID;
        }
        if (!["jpg", "jpeg", "png", "bmp", "gif", "tiff", "webp", "heif", "heic", "avif", "jxl"].includes(img_ext_name)) {
            // 原始图片格式不支持
            return TaskValidStatus.INVALID;
        }
        const new_image_url = replaceFileExtension(image_url, this.image_param.format);
        const resp2 = await fetchSyncPost("/api/asset/statAsset", { "path": new_image_url });
        if (resp2.code === 0 && resp2.data.size > 1024) {
            // 目标转换图片已存在
            return TaskValidStatus.COMPLETE;
        } else {
            return TaskValidStatus.VALID;
        }


    }

    public async convertDocumentImage(block_ID: string) {
        const { path: doc_path, notebook } = await request("/api/filetree/getPathByID", { id: block_ID });
        const doc_json = (await fetchSyncPost("/api/file/getFile", { path: `data/${notebook}${doc_path}` })) as any;
        // image_url -> block_id
        const images_nodeid = new Map<string, any>();

        // 解析doc_json中的图片 DFS遍历
        const node_stack = [["0", doc_json]];
        while (node_stack.length > 0) {
            let [prev_id, cur_node] = node_stack.pop();
            if (cur_node["Type"] === "NodeImage") {
                //  找到Type为"NodeLinkDest"的节点
                for (let child_node of cur_node["Children"]) {
                    if (child_node["Type"] === "NodeLinkDest") {
                        const img_url = child_node["Data"]
                        if (!images_nodeid.has(img_url))
                            images_nodeid.set(img_url, new Set<string>());
                        images_nodeid.get(img_url).add(prev_id);
                        break;
                    }
                }
            }
            else if ("ID" in cur_node && "Children" in cur_node) {
                for (let child_node of cur_node["Children"]) {
                    node_stack.push([cur_node["ID"], child_node]);
                }
            }
        }
        const tasks = []
        for (const [img_url, block_ids] of images_nodeid) {
            // console.log(img_url, block_ids)
            if (isLocalURL(img_url)) {
                for (let block_id of block_ids) {
                    tasks.push({
                        "image_url": img_url,
                        "succ_callback":
                            (o_img_url: string, n_img_url: string) => this.updateBlockImage(o_img_url, n_img_url, block_id)
                    });
                }
            }
        }
        this.createTask(tasks)
    }
    public async convertSingleImage(image_url: string, block_ID: string, content_type = "img") {
        this.createTask([{
            "image_url": image_url,
            "succ_callback": (o_img_url: string, n_img_url: string) => this.updateBlockImage(o_img_url, n_img_url, block_ID, content_type)
        }]);
    }

    private async updateBlockImage(old_image_url: string, new_image_url: string, block_id: string, content_type = "img") {
        this.block_lock.acquire(block_id, async () => {
            const resp = await fetchSyncPost("/api/block/getBlockKramdown", { id: block_id });
            if (resp.code !== 0) {
                log.warn(`获取块内容失败: ${resp.msg}`, old_image_url, block_id);
                return;
            }

            const block_markdown = resp.data.kramdown.replace(/%20/g, " ");
            let result;

            switch (content_type) {
                case "img":
                    result = this.mdimage_replacer.replaceImage(block_markdown, old_image_url, new_image_url);
                    break;
                case "link":
                    result = this.mdimage_replacer.replaceLink2Image(block_markdown, old_image_url, new_image_url);
                    break;
                default:
                    result = this.mdimage_replacer.replaceImage(block_markdown, old_image_url, new_image_url);
                    break;
            }

            const { hasImage: hasMatch, replacedContent } = result;

            if (!hasMatch) {
                log.warn(`替换图片失败, 块中不包含源文件.`, old_image_url, block_id);
                return;
            }
            // if(block_markdown.includes("w7knoc9"))
            //     log.info(`${block_id}\nORI\n${block_markdown}\nNEW\n${replacedContent}`)
            
            fetchSyncPost("/api/block/updateBlock", {
                "dataType": "markdown",
                "data": replacedContent,
                "id": block_id
            }).then(resp => {
                if (resp.code === 0) {
                    log.info(`块内容更新成功.`, old_image_url, new_image_url, block_id);
                } else {
                    log.warn(`块内容更新失败: ${resp.msg}`, old_image_url, new_image_url, block_id);
                }
            });
            // 添加延迟, 锁不能立即释放, 等待siyuan-kernel在后端完成block更新
            await new Promise(resolve => setTimeout(resolve, 500));
        });
    }

    private create_worker(): Worker {
        return new Worker("./plugins/siyuan-plugin-ImageFactory/magick-worker.js", { type: 'module' });
    }
}

