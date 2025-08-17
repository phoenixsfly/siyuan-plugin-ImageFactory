export function getFileExtension(fileUrl: string, lower_case: boolean = false): string {
    let normalizedPath = fileUrl.trim();

    // 移除末尾的斜杠
    normalizedPath = normalizedPath.replace(/\/+$/, '');

    // 处理网络URL，提取pathname
    if (normalizedPath.match(/^https?:\/\//)) {
        try {
            const url = new URL(normalizedPath);
            // 解码 URL 路径名
            normalizedPath = decodeURIComponent(url.pathname);
        } catch {
            // URL解析失败，继续使用原始路径
        }
    }

    // 直接使用正则表达式提取扩展名
    const match = normalizedPath.match(/\.([^/.]+)$/);
    return match ? (lower_case ? match[1].toLowerCase() : match[1]) : '';
}

export function replaceFileExtension(fileUrl: string, newExtension: string): string {
    let normalizedPath = fileUrl.trim();
    
    // 移除末尾的斜杠
    const hasTrailingSlash = normalizedPath.endsWith('/');
    normalizedPath = normalizedPath.replace(/\/+$/, '');
    
    let baseUrl = '';
    let pathPart = normalizedPath;
    let queryPart = '';
    let hashPart = '';
    
    // 处理网络URL，分离baseUrl和path
    if (normalizedPath.match(/^https?:\/\//)) {
        try {
            const url = new URL(normalizedPath);
            baseUrl = url.origin;
            // 解码 URL 路径名
            pathPart = decodeURIComponent(url.pathname);
            queryPart = url.search;
            hashPart = url.hash;
        } catch {
            // URL解析失败，直接处理整个字符串
        }
    }
    
    // 清理新扩展名（移除开头的点）
    const cleanExtension = newExtension.replace(/^\.+/, '');
    
    // 检查文件是否有扩展名
    const hasExtension = pathPart.match(/\.([^/.]+)$/);
    
    let newPath;
    if (hasExtension) {
        // 替换扩展名
        newPath = pathPart.replace(/\.([^/.]+)$/, `.${cleanExtension}`);
    } else {
        // 如果没有扩展名，直接添加
        newPath = `${pathPart}.${cleanExtension}`;
    }
    
    // 重新组合完整URL（添加回查询参数和锚点）
    let result = baseUrl + newPath + queryPart + hashPart;
    
    // 恢复末尾斜杠
    if (hasTrailingSlash && !result.endsWith('/')) {
        result += '/';
    }
    
    return result;
}

export function isLocalURL(fileUrl: string): boolean {
    return !fileUrl.match(/^https?:\/\//);
}