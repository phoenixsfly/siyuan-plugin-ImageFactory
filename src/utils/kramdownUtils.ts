type ImageReplaceResult = {
  hasImage: boolean;       // 是否包含原始图片
  replacedContent: string; // 替换后的内容
  replacedCount: number;   // 替换次数
}

class KramdownImageReplacer {
  /**
   * 标准化路径，用于比较
   */
  private normalizePath(path: string): string {
    try {
      // 移除引号
      path = path.replace(/^["']|["']$/g, '');
      
      // 统一路径分隔符为正斜杠
      path = path.replace(/\\/g, '/');
      
      // 移除多余的斜杠
      path = path.replace(/\/+/g, '/');
      
      // 移除查询参数和锚点
      path = path.replace(/[?#].*$/, '');

      // 对所有路径类型都应用URL解码，处理空格等特殊字符
      try {
        path = decodeURIComponent(path);
      } catch (e) {
        // 如果解码失败，保留原始路径
        console.warn('Failed to decode path:', path);
      }
      
      // 网络路径处理
      if (this.isNetworkPath(path)) {
        try {
          const url = new URL(path);
          // 解码 URL 路径名并规范化
          const pathParts = url.pathname.split('/').filter(Boolean);
          const normalized = [];
          
          for (const part of pathParts) {
            if (part === '..') {
              normalized.pop();
            } else if (part !== '.') {
              normalized.push(part);
            }
          }
          
          return `${url.protocol}//${url.host}/${normalized.join('/')}`.toLowerCase();
        } catch {
          // URL 解析失败，退回到基本处理
          return path.toLowerCase();
        }
      }
      
      // 本地路径处理
      // 移除开头的 ./
      path = path.replace(/^\.\//, '');
      
      // 处理 ../
      const parts = path.split('/');
      const normalized: string[] = [];
      for (const part of parts) {
        if (part === '..') {
          if (normalized.length > 0 && normalized[normalized.length - 1] !== '..') {
            normalized.pop();
          } else {
            normalized.push(part);
          }
        } else if (part !== '.' && part !== '') {
          normalized.push(part);
        }
      }
      
      return normalized.join('/').toLowerCase();
    } catch (error) {
      // 处理任何异常，返回原始路径的小写形式
      console.warn('Path normalization failed:', error);
      return path.toLowerCase();
    }
  }

  /**
   * 判断是否为网络路径
   */
  private isNetworkPath(path: string): boolean {
    return /^https?:\/\//i.test(path) || /^file:\/\//i.test(path);
  }

  /**
   * 检查两个路径是否匹配
   */
  private pathsMatch(path1: string, path2: string): boolean {
    try {
      const normalized1 = this.normalizePath(path1);
      const normalized2 = this.normalizePath(path2);
      return normalized1 === normalized2;
    } catch {
      // 如果路径规范化失败，退回到简单字符串比较
      return path1.toLowerCase() === path2.toLowerCase();
    }
  }

  /**
   * 从Markdown内容中排除代码块
   */
  private excludeCodeBlocks(content: string, callback: (text: string, isCode: boolean, index: number) => string): string {
    const parts: {text: string, isCode: boolean, index: number}[] = [];
    let currentIndex = 0;
    
    // 查找所有代码块
    const codeBlockRegex = /```[\s\S]*?```|`[^`]+`/g;
    let match;
    let lastIndex = 0;
    
    while ((match = codeBlockRegex.exec(content)) !== null) {
      // 添加代码块前的文本
      if (match.index > lastIndex) {
        parts.push({
          text: content.substring(lastIndex, match.index),
          isCode: false,
          index: currentIndex
        });
        currentIndex++;
      }
      
      // 添加代码块
      parts.push({
        text: match[0],
        isCode: true,
        index: currentIndex
      });
      currentIndex++;
      
      lastIndex = match.index + match[0].length;
    }
    
    // 添加最后一部分
    if (lastIndex < content.length) {
      parts.push({
        text: content.substring(lastIndex),
        isCode: false,
        index: currentIndex
      });
    }
    
    // 分别处理代码块和非代码块部分
    return parts.map(part => callback(part.text, part.isCode, part.index)).join('');
  }

  /**
   * 替换Kramdown中的图片
   */
  public replaceImage(content: string, sourceImagePath: string, targetImagePath: string): ImageReplaceResult {
    let hasImage = false;
    let replacedCount = 0;
    
    // 处理代码块和非代码块部分
    const result = this.excludeCodeBlocks(content, (text, isCode) => {
      if (isCode) {
        return text; // 保持代码块不变
      }
      
      let resultText = text;
      
      // 1. 处理内联图片语法: ![alt](path) 或 ![alt](path "title")
      const inlineResult = this.processInlineElement(
        resultText,
        /!\[([^\]]*)\]\(([^)]+)\)/g,
        (match, groups) => {
          const [alt, pathAndTitle] = groups;
          const {path, title} = this.parsePathAndTitle(pathAndTitle);
          
          if (this.pathsMatch(path, sourceImagePath)) {
            const newPathPart = this.buildPathPart(targetImagePath, title);
            return `![${alt}](${newPathPart})`;
          }
          return match;
        }
      );
      resultText = inlineResult.text;
      if (inlineResult.hasMatch) {
        hasImage = true;
        replacedCount += inlineResult.count;
      }

      // 2. 处理带属性的内联图片: ![alt](path){attributes}
      const inlineWithAttrsResult = this.processInlineElement(
        resultText,
        /!\[([^\]]*)\]\(([^)]+)\)\{([^}]*)\}/g,
        (match, groups) => {
          const [alt, pathAndTitle, attrs] = groups;
          const {path, title} = this.parsePathAndTitle(pathAndTitle);
          
          if (this.pathsMatch(path, sourceImagePath)) {
            const newPathPart = this.buildPathPart(targetImagePath, title);
            return `![${alt}](${newPathPart}){${attrs}}`;
          }
          return match;
        }
      );
      resultText = inlineWithAttrsResult.text;
      if (inlineWithAttrsResult.hasMatch) {
        hasImage = true;
        replacedCount += inlineWithAttrsResult.count;
      }

      // 3. 处理参考式图片定义: [ref]: path 或 [ref]: path "title"
      const referenceDefResult = this.processReferenceDefinitions(resultText, sourceImagePath, targetImagePath);
      resultText = referenceDefResult.text;
      if (referenceDefResult.hasMatch) {
        hasImage = true;
        replacedCount += referenceDefResult.count;
      }

      // 4. 检查参考式图片使用: ![alt][ref]
      const referenceUsageRegex = /!\[([^\]]*)\]\[([^\]]+)\]/g;
      resultText = resultText.replace(referenceUsageRegex, (match, _alt, refId) => {
        if (referenceDefResult.usages.has(refId)) {
          hasImage = true;
          return match; // 保持引用不变，因为已经更新了定义
        }
        return match;
      });

      // 5. 处理HTML img标签
      // 更健壮的HTML img标签正则表达式，处理多行和无引号属性
      const htmlImgRegex = /<img\s+(?:[^>]*?\s+)?src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))(?:\s[^>]*)?>/gi;
      resultText = resultText.replace(htmlImgRegex, (match, doubleQuoteSrc, singleQuoteSrc, noQuoteSrc) => {
        const src = doubleQuoteSrc || singleQuoteSrc || noQuoteSrc;
        
        if (this.pathsMatch(src, sourceImagePath)) {
          hasImage = true;
          replacedCount++;
          
          // 根据原始匹配使用的引号类型替换src
          if (doubleQuoteSrc) {
            return match.replace(doubleQuoteSrc, targetImagePath);
          } else if (singleQuoteSrc) {
            return match.replace(singleQuoteSrc, targetImagePath);
          } else {
            return match.replace(noQuoteSrc, targetImagePath);
          }
        }
        
        return match;
      });

      return resultText;
    });

    return {
      hasImage,
      replacedContent: result,
      replacedCount
    };
  }

  /**
   * 便捷方法：只检查是否包含图片
   */
  public hasImage(content: string, imagePath: string): boolean {
    return this.replaceImage(content, imagePath, imagePath).hasImage;
  }

  /**
   * 解析路径和标题的通用方法
   */
  private parsePathAndTitle(pathAndTitle: string): {path: string, title: string | null} {
    const titleMatch = pathAndTitle.match(/^(.+?)\s+["']([^"']*)["']$/);
    if (titleMatch) {
      return {
        path: titleMatch[1].trim(),
        title: titleMatch[2]
      };
    }
    return {
      path: pathAndTitle.trim(),
      title: null
    };
  }

  /**
   * 构建路径部分的通用方法
   */
  private buildPathPart(targetPath: string, title: string | null): string {
    return title ? `${targetPath} "${title}"` : targetPath;
  }

  /**
   * 处理内联语法的通用方法
   */
  private processInlineElement(
    text: string,
    regex: RegExp,
    replacer: (match: string, groups: string[]) => string
  ): {text: string, hasMatch: boolean, count: number} {
    let hasMatch = false;
    let count = 0;
    
    const result = text.replace(regex, (...args) => {
      const match = args[0];
      const groups = args.slice(1, -2); // 排除最后的 offset 和 string 参数
      
      // 通过调用者传入的 replacer 函数来处理具体的替换逻辑
      const replaced = replacer(match, groups);
      if (replaced !== match) {
        hasMatch = true;
        count++;
      }
      return replaced;
    });
    
    return {text: result, hasMatch, count};
  }

  /**
   * 处理参考式定义的通用方法
   */
  private processReferenceDefinitions(
    text: string,
    sourcePath: string,
    targetPath: string
  ): {text: string, hasMatch: boolean, count: number, usages: Map<string, string>} {
    let hasMatch = false;
    let count = 0;
    const referenceUsages: Map<string, string> = new Map();
    
    const referenceDefRegex = /^\s*\[([^\]]+)\]:\s*(.+)$/gm;
    const result = text.replace(referenceDefRegex, (match, refId, pathAndTitle) => {
      const {path, title} = this.parsePathAndTitle(pathAndTitle);
      
      if (this.pathsMatch(path, sourcePath)) {
        hasMatch = true;
        count++;
        referenceUsages.set(refId, match);
        const newPathPart = this.buildPathPart(targetPath, title);
        return `[${refId}]: ${newPathPart}`;
      }
      
      return match;
    });
    
    return {text: result, hasMatch, count, usages: referenceUsages};
  }

  /**
   * 替换链接为图片
   */
  public replaceLink2Image(content: string, sourceLinkPath: string, targetImagePath: string): ImageReplaceResult {
    let hasImage = false;
    let replacedCount = 0;
    
    // 处理代码块和非代码块部分
    const result = this.excludeCodeBlocks(content, (text, isCode) => {
      if (isCode) {
        return text; // 保持代码块不变
      }
      
      let resultText = text;
      
      // 1. 处理内联链接语法: [text](url) 或 [text](url "title") -> ![text](url) 或 ![text](url "title")
      const inlineResult = this.processInlineElement(
        resultText,
        /\[([^\]]*)\]\(([^)]+)\)/g,
        (match, groups) => {
          const [text, pathAndTitle] = groups;
          const {path, title} = this.parsePathAndTitle(pathAndTitle);
          
          if (this.pathsMatch(path, sourceLinkPath)) {
            const newPathPart = this.buildPathPart(targetImagePath, title);
            return `![${text}](${newPathPart})`;
          }
          return match;
        }
      );
      resultText = inlineResult.text;
      if (inlineResult.hasMatch) {
        hasImage = true;
        replacedCount += inlineResult.count;
      }

      // 2. 处理带属性的内联链接: [text](url){attributes} -> ![text](url){attributes}
      const inlineWithAttrsResult = this.processInlineElement(
        resultText,
        /\[([^\]]*)\]\(([^)]+)\)\{([^}]*)\}/g,
        (match, groups) => {
          const [text, pathAndTitle, attrs] = groups;
          const {path, title} = this.parsePathAndTitle(pathAndTitle);
          
          if (this.pathsMatch(path, sourceLinkPath)) {
            const newPathPart = this.buildPathPart(targetImagePath, title);
            return `![${text}](${newPathPart}){${attrs}}`;
          }
          return match;
        }
      );
      resultText = inlineWithAttrsResult.text;
      if (inlineWithAttrsResult.hasMatch) {
        hasImage = true;
        replacedCount += inlineWithAttrsResult.count;
      }

      // 3. 处理参考式链接定义: [ref]: url 或 [ref]: url "title"
      const referenceDefResult = this.processReferenceDefinitions(resultText, sourceLinkPath, targetImagePath);
      resultText = referenceDefResult.text;
      if (referenceDefResult.hasMatch) {
        hasImage = true;
        replacedCount += referenceDefResult.count;
      }

      // 4. 处理参考式链接使用: [text][ref] -> ![text][ref]
      const referenceUsageRegex = /\[([^\]]*)\]\[([^\]]+)\]/g;
      resultText = resultText.replace(referenceUsageRegex, (match, text, refId) => {
        if (referenceDefResult.usages.has(refId)) {
          hasImage = true;
          return `![${text}][${refId}]`;
        }
        return match;
      });

      // 5. 处理自引用链接: [text] (当存在对应的参考定义时) -> ![text]
      const autoRefRegex = /\[([^\]]+)\](?!\[|\()/g;
      resultText = resultText.replace(autoRefRegex, (match, text) => {
        if (referenceDefResult.usages.has(text)) {
          hasImage = true;
          return `![${text}]`;
        }
        return match;
      });

      // 6. 处理HTML a标签
      const htmlLinkRegex = /<a\s+(?:[^>]*?\s+)?href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))(?:\s[^>]*)?>(.*?)<\/a>/gi;
      resultText = resultText.replace(htmlLinkRegex, (match, doubleQuoteHref, singleQuoteHref, noQuoteHref, linkText) => {
        const href = doubleQuoteHref || singleQuoteHref || noQuoteHref;
        
        if (this.pathsMatch(href, sourceLinkPath)) {
          hasImage = true;
          replacedCount++;
          
          // 转换为图片格式，保持原有的引号风格
          if (doubleQuoteHref) {
            return `![${linkText}](${targetImagePath})`;
          } else if (singleQuoteHref) {
            return `![${linkText}](${targetImagePath})`;
          } else {
            return `![${linkText}](${targetImagePath})`;
          }
        }
        
        return match;
      });

      return resultText;
    });

      return {
        hasImage,
        replacedContent: result,
        replacedCount
      };
    }

    /**
     * 便捷方法：只检查是否包含链接
     */
    public hasLink(content: string, linkPath: string): boolean {
      return this.replaceLink2Image(content, linkPath, linkPath).hasImage;
    }
  }

  export { KramdownImageReplacer };
  export type { ImageReplaceResult };