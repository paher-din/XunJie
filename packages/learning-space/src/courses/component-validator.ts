import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import {
  componentImportSchema,
  componentValidationReportSchema,
  manifestAlgorithm,
  manifestAlgorithmOperations,
  manifestCapabilityLevel,
  manifestDependencies,
  manifestOperations,
  manifestSession,
  resolveStateShapePath,
  runtimeAdapter,
  type ComponentImport,
  type ComponentValidationDiagnostic,
  type ComponentValidationReport,
  type StateShape,
} from '@xunjie/contracts/components';
import { semanticAdapters } from '@xunjie/contracts/question-drafts';
import type { TeacherComponentAuthoredSource } from '@xunjie/contracts/teacher-component-library';
import { productNativeAdapters } from '../learning-data/native-process.js';

export interface ValidateComponentOptions {
  authoredSource?: TeacherComponentAuthoredSource;
  knownRegisteredAdapters?: ReadonlySet<string>;
}

const KNOWN_RUNTIME_ADAPTERS = new Set(['icarus-alu@1']);

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function addDiagnostic(
  list: ComponentValidationDiagnostic[],
  diagnostic: ComponentValidationDiagnostic,
) {
  if (list.length < 100) list.push(diagnostic);
}

function inferCapabilityLevel(raw: unknown): 'C1' | 'C2' | 'C3' | 'C4' {
  if (!raw || typeof raw !== 'object') return 'C1';
  const manifest = (raw as { manifest?: unknown }).manifest;
  if (!manifest || typeof manifest !== 'object') return 'C1';
  const record = manifest as Record<string, unknown>;
  if (record.session || (record.execution && typeof record.execution === 'object' && (record.execution as { kind?: unknown }).kind === 'native-session')) {
    return 'C4';
  }
  if (record.algorithm || record.runtime || (record.execution && typeof record.execution === 'object')) {
    return 'C3';
  }
  if (Array.isArray(record.dependencies) && record.dependencies.length > 0) {
    return 'C2';
  }
  return 'C1';
}

function checkBase64Resource(
  base64: string,
  expected: { sha256: string; byteLength: number; resourceId: string },
  opts: { requireUtf8?: boolean; requireWasm?: boolean; field: string; file?: string },
  errors: ComponentValidationDiagnostic[],
): Buffer | null {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64) {
    addDiagnostic(errors, {
      severity: 'error',
      code: 'RESOURCE_BASE64_INVALID',
      category: 'resource',
      location: { ...(opts.file ? { file: opts.file } : {}), field: opts.field },
      message: `资源 ${expected.resourceId} 的 Base64 编码不规范。`,
      fixHint: '请重新生成标准的无换行 Base64 资源编码。',
    });
    return null;
  }
  if (bytes.byteLength !== expected.byteLength) {
    addDiagnostic(errors, {
      severity: 'error',
      code: 'RESOURCE_BYTE_LENGTH_MISMATCH',
      category: 'resource',
      location: { ...(opts.file ? { file: opts.file } : {}), field: opts.field },
      message: `资源 ${expected.resourceId} 声明字节数 (${expected.byteLength}) 与实际字节数 (${bytes.byteLength}) 不一致。`,
      fixHint: '请重新计算资源 byteLength 并同步更新清单。',
    });
    return null;
  }
  const actualDigest = sha256Hex(bytes);
  if (actualDigest !== expected.sha256) {
    addDiagnostic(errors, {
      severity: 'error',
      code: 'RESOURCE_SHA256_MISMATCH',
      category: 'resource',
      location: { ...(opts.file ? { file: opts.file } : {}), field: opts.field },
      message: `资源 ${expected.resourceId} 的 SHA-256 摘要校验失败。`,
      fixHint: `实际摘要为 ${actualDigest.slice(0, 12)}…，请更新清单 sha256 或重新打包。`,
    });
    return null;
  }
  if (opts.requireUtf8 && !Buffer.from(bytes.toString('utf8')).equals(bytes)) {
    addDiagnostic(errors, {
      severity: 'error',
      code: 'RESOURCE_INVALID_UTF8',
      category: 'resource',
      location: { ...(opts.file ? { file: opts.file } : {}), field: opts.field },
      message: `文本资源 ${expected.resourceId} 包含非法 UTF-8 字节序列。`,
      fixHint: '请确保 HTML 与脚本资源使用标准 UTF-8 编码保存。',
    });
    return null;
  }
  if (opts.requireWasm && (bytes.byteLength < 4 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d)) {
    addDiagnostic(errors, {
      severity: 'error',
      code: 'WASM_MAGIC_INVALID',
      category: 'resource',
      location: { ...(opts.file ? { file: opts.file } : {}), field: opts.field },
      message: `WebAssembly 资源 ${expected.resourceId} 缺少合法的 \\0asm 魔数头。`,
      fixHint: '请确认上传的是编译后的有效 .wasm 二进制模块。',
    });
    return null;
  }
  return bytes;
}

const FORBIDDEN_SECURITY_RULES: readonly { code: string; pattern: RegExp; message: string; fixHint: string }[] = [
  {
    code: 'FORBIDDEN_FETCH_API',
    pattern: /\bfetch\s*\(/,
    message: '禁止调用 fetch() 发起外部网络请求。',
    fixHint: '课程组件必须在离线沙箱中运行，请改为使用宿主传入的材料或本地计算逻辑。',
  },
  {
    code: 'FORBIDDEN_XHR_API',
    pattern: /\b(XMLHttpRequest|WebSocket|EventSource)\b/,
    message: '禁止使用 XMLHttpRequest、WebSocket 或 EventSource。',
    fixHint: '请移除实时网络通信接口，仅通过 window.courseWork 或宿主执行协议通信。',
  },
  {
    code: 'FORBIDDEN_BEACON_API',
    pattern: /navigator\s*\.\s*sendBeacon\b/,
    message: '禁止调用 navigator.sendBeacon。',
    fixHint: '请移除数据外发调用。',
  },
  {
    code: 'FORBIDDEN_COOKIE_ACCESS',
    pattern: /\bdocument\s*\.\s*cookie\b/,
    message: '禁止读写 document.cookie。',
    fixHint: '组件状态请通过 window.courseWork.save 持久化，不得读写 Cookie。',
  },
  {
    code: 'FORBIDDEN_WEB_STORAGE',
    pattern: /\b(localStorage|sessionStorage)\b/,
    message: '禁止访问 localStorage 或 sessionStorage。',
    fixHint: '多设备同步与可恢复状态须通过 stateShape + window.courseWork 保存。',
  },
  {
    code: 'FORBIDDEN_TOP_NAVIGATION',
    pattern: /\b(window\s*\.\s*top|window\s*\.\s*open\s*\()/,
    message: '禁止访问 window.top 或调用 window.open()。',
    fixHint: '组件禁止跳出沙箱或弹窗导航，请保持在当前宿主视图内交互。',
  },
  {
    code: 'FORBIDDEN_EXTERNAL_URL',
    pattern: /(?:<(?:script|iframe|object|embed|link)\b[^>]*(?:src|href)\s*=|@import\s+(?:url\s*\()?)\s*['"]?https?:\/\//i,
    message: '禁止引用外部 HTTP/HTTPS 脚本、样式表或嵌帧资源。',
    fixHint: '请使用 formatVersion 4 dependencies 声明锁定摘要的本地依赖，或内联资源。',
  },
];

function scanSecurityText(
  text: string,
  location: { file?: string; field?: string },
  errors: ComponentValidationDiagnostic[],
) {
  for (const rule of FORBIDDEN_SECURITY_RULES) {
    const match = rule.pattern.exec(text);
    if (!match) continue;
    const line = text.slice(0, match.index).split('\n').length;
    addDiagnostic(errors, {
      severity: 'error',
      code: rule.code,
      category: 'security',
      location: { ...location, line },
      message: rule.message,
      fixHint: rule.fixHint,
    });
  }
}

function collectLargeStringFields(shape: StateShape, prefix = ''): string[] {
  if (shape.type === 'string') return shape.maxLength >= 8000 ? [prefix || 'root'] : [];
  if (shape.type === 'array') return collectLargeStringFields(shape.items, `${prefix}[]`);
  if (shape.type === 'object') {
    return Object.entries(shape.properties).flatMap(([key, child]) =>
      collectLargeStringFields(child, prefix ? `${prefix}.${key}` : key));
  }
  return [];
}

function checkManifestSpecifics(
  bundle: ComponentImport,
  authoredSource: TeacherComponentAuthoredSource | undefined,
  knownRegisteredAdapters: ReadonlySet<string> | undefined,
  errors: ComponentValidationDiagnostic[],
  warnings: ComponentValidationDiagnostic[],
) {
  const { manifest } = bundle;
  const session = manifestSession(manifest);
  if (session && !productNativeAdapters.some(adapter => adapter.adapterId === session.adapterId && adapter.adapterVersion === session.adapterVersion)) {
    addDiagnostic(errors, {
      severity: 'error',
      code: 'UNKNOWN_NATIVE_ADAPTER',
      category: 'execution-plan',
      location: { field: manifest.formatVersion === 4 ? 'manifest.execution.session.adapterId' : 'manifest.session.adapterId' },
      message: `未识别的宿主原生会话适配器 ${session.adapterId}@v${session.adapterVersion}。`,
      fixHint: '仅可引用当前产品已预装的 native adapterId 与 adapterVersion。',
    });
  }

  const runtime = runtimeAdapter(manifest);
  if (runtime && !KNOWN_RUNTIME_ADAPTERS.has(`${runtime.adapterId}@${runtime.adapterVersion}`)) {
    addDiagnostic(errors, {
      severity: 'error',
      code: 'UNKNOWN_RUNTIME_ADAPTER',
      category: 'execution-plan',
      location: { field: manifest.formatVersion === 4 ? 'manifest.execution.runtime.adapterId' : 'manifest.runtime.adapterId' },
      message: `未识别的浏览器工具链适配器 ${runtime.adapterId}@v${runtime.adapterVersion}。`,
      fixHint: '仅可引用宿主内置的浏览器 runtime adapterId 与 adapterVersion。',
    });
  }

  const largeFields = collectLargeStringFields(manifest.stateShape);
  if (largeFields.length) {
    addDiagnostic(warnings, {
      severity: 'warning',
      code: 'LARGE_STRING_IN_STATE_SHAPE',
      category: 'schema',
      location: { field: `manifest.stateShape.${largeFields[0]}` },
      message: `状态结构中的字符串字段（${largeFields.slice(0, 3).join('、')}）上限超过 8000 字符。`,
      fixHint: '大段只读课堂材料建议通过课程材料与 window.courseWork.materials 传入，避免写入学生可变状态。',
    });
  }

  if (manifest.formatVersion === 4) {
    const declaredOps = new Set(manifestOperations(manifest));
    const algoOps = manifestAlgorithmOperations(manifest);

    if (manifest.semanticReferences?.length) {
      for (const [index, ref] of manifest.semanticReferences.entries()) {
        if (ref.kind === 'state-objects') {
          const target = resolveStateShapePath(manifest.stateShape, ref.listPath);
          if (!target || target.type !== 'array' || target.items.type !== 'object') {
            addDiagnostic(errors, {
              severity: 'error',
              code: 'SEMANTIC_REF_INVALID_LIST_PATH',
              category: 'semantic-ref',
              location: { field: `manifest.semanticReferences[${index}].listPath` },
              message: `语义引用 listPath "${ref.listPath}" 在 stateShape 中不是对象数组。`,
              fixHint: '请确认 listPath 指向 stateShape 内的 object array 节点。',
            });
          } else {
            const props = target.items.properties;
            const missingFields = [ref.idField, ref.titleField, ...ref.summaryFields].filter(name => !Object.hasOwn(props, name));
            if (missingFields.length) {
              addDiagnostic(errors, {
                severity: 'error',
                code: 'SEMANTIC_REF_MISSING_ITEM_FIELDS',
                category: 'semantic-ref',
                location: { field: `manifest.semanticReferences[${index}]` },
                message: `语义引用引用了不存在于 ${ref.listPath} 元素结构中的字段：${missingFields.join('、')}。`,
                fixHint: '请补齐 stateShape 对象属性或修正 idField / titleField / summaryFields。',
              });
            }
          }
        } else if (ref.kind === 'observation-records') {
          if (!declaredOps.has(ref.operationId)) {
            addDiagnostic(errors, {
              severity: 'error',
              code: 'SEMANTIC_REF_UNKNOWN_OPERATION',
              category: 'semantic-ref',
              location: { field: `manifest.semanticReferences[${index}].operationId` },
              message: `语义引用了未声明的操作 "${ref.operationId}"。`,
              fixHint: '请引用 manifest.execution 中已声明的 operationId。',
            });
          }
        } else if (ref.kind === 'registered') {
          const known = Object.hasOwn(semanticAdapters, ref.typeId) || !!knownRegisteredAdapters?.has(ref.typeId);
          if (!known) {
            addDiagnostic(errors, {
              severity: 'error',
              code: 'SEMANTIC_REF_UNKNOWN_ADAPTER',
              category: 'semantic-ref',
              location: { field: `manifest.semanticReferences[${index}].typeId` },
              message: `平台尚未注册专用的语义引用适配器 "${ref.typeId}"。`,
              fixHint: '自制组件建议使用通用声明式语义引用（component-state-objects 等）。',
            });
          }
        }
      }
    }

    if (manifest.agentInterface) {
      const iface = manifest.agentInterface;
      for (const [vIndex, view] of (iface.stateViews ?? []).entries()) {
        for (const [fIndex, field] of view.fields.entries()) {
          if (!resolveStateShapePath(manifest.stateShape, field.path)) {
            addDiagnostic(errors, {
              severity: 'error',
              code: 'AGENT_STATE_VIEW_UNKNOWN_PATH',
              category: 'agent-interface',
              location: { field: `manifest.agentInterface.stateViews[${vIndex}].fields[${fIndex}].path` },
              message: `Agent 只读视图字段路径 "${field.path}" 不存在于 stateShape 中。`,
              fixHint: '请使用点号路径引用 stateShape 中已声明的字段。',
            });
          }
        }
      }
      for (const [oIndex, obs] of (iface.observationViews ?? []).entries()) {
        for (const opId of obs.operationIds) {
          if (!declaredOps.has(opId)) {
            addDiagnostic(errors, {
              severity: 'error',
              code: 'AGENT_OBS_VIEW_UNKNOWN_OP',
              category: 'agent-interface',
              location: { field: `manifest.agentInterface.observationViews[${oIndex}].operationIds` },
              message: `Agent 观察视图引用了未声明的 operationId "${opId}"。`,
              fixHint: '请确保 observationViews.operationIds 仅引用已声明操作。',
            });
          }
        }
      }
      for (const [eIndex, op] of (iface.exposedOperations ?? []).entries()) {
        if (!declaredOps.has(op.operationId)) {
          addDiagnostic(errors, {
            severity: 'error',
            code: 'AGENT_EXPOSED_OP_UNKNOWN',
            category: 'agent-interface',
            location: { field: `manifest.agentInterface.exposedOperations[${eIndex}].operationId` },
            message: `Agent 暴露操作引用了未声明的 operationId "${op.operationId}"。`,
            fixHint: '请检查 manifest.execution 中的操作列表。',
          });
        }
        if (op.toolDescription.trim().length < 12) {
          addDiagnostic(warnings, {
            severity: 'warning',
            code: 'AGENT_OP_DESCRIPTION_TOO_SHORT',
            category: 'agent-interface',
            location: { field: `manifest.agentInterface.exposedOperations[${eIndex}].toolDescription` },
            message: `工具说明 "${op.toolDescription}" 过短，可能影响工作区 Agent 正确决策触发时机。`,
            fixHint: '建议用 1–2 句中文说明该验证操作何时使用及前置前提。',
          });
        }
        if (op.parameterShape) {
          const baseParams = algoOps?.find(item => item.operationId === op.operationId)?.parameters
            ?? runtime?.operations.find(item => item.operationId === op.operationId)?.parameters
            ?? (session?.operation.operationId === op.operationId ? session.operation.parameters : undefined);
          if (baseParams && op.parameterShape.type === 'object' && baseParams.type === 'object') {
            const unknownKeys = Object.keys(op.parameterShape.properties).filter(k => !Object.hasOwn(baseParams.properties, k));
            if (unknownKeys.length) {
              addDiagnostic(errors, {
                severity: 'error',
                code: 'AGENT_OP_PARAMETER_EXCEEDS_CONTRACT',
                category: 'agent-interface',
                location: { field: `manifest.agentInterface.exposedOperations[${eIndex}].parameterShape` },
                message: `Agent 参数约束包含了原操作未声明的字段：${unknownKeys.join('、')}。`,
                fixHint: 'Agent 暴露参数只能是原操作 parameters 的子集。',
              });
            }
          }
        }
      }
    } else if (manifest.requiredCapabilities.includes('workspace.read')) {
      addDiagnostic(warnings, {
        severity: 'warning',
        code: 'MISSING_AGENT_STATE_VIEW',
        category: 'agent-interface',
        location: { field: 'manifest.agentInterface' },
        message: '该有状态组件尚未声明 agentInterface.stateViews，工作区助手只能看到泛化的状态字典。',
        fixHint: '建议声明 1 个精选只读状态投影视图，并填写教学非声明清单，减少助手误判。',
      });
    }

    if (!manifest.meta?.summary?.trim()) {
      addDiagnostic(warnings, {
        severity: 'warning',
        code: 'MISSING_COMPONENT_SUMMARY',
        category: 'schema',
        location: { field: 'manifest.meta.summary' },
        message: '尚未填写组件适用场景与简介（summary）。',
        fixHint: '填写简短教学简介可帮助自己在组件库与任务装配时快速检索。',
      });
    }

    if (!manifest.selfTest) {
      addDiagnostic(warnings, {
        severity: 'warning',
        code: 'MISSING_SELF_TEST',
        category: 'self-test',
        location: { field: 'manifest.selfTest' },
        message: '尚未声明组件自检步骤（selfTest）。',
        fixHint: '建议至少提供一条正面读写或状态校验与一条非法输入拒绝的负例检查。',
      });
    } else if ('checks' in manifest.selfTest && !manifest.selfTest.checks.some(item => !item.expectValid)) {
      addDiagnostic(warnings, {
        severity: 'warning',
        code: 'MISSING_NEGATIVE_SELF_TEST',
        category: 'self-test',
        location: { field: 'manifest.selfTest.checks' },
        message: '自检中尚缺少预期拒绝非法状态的负例（expectValid: false）。',
        fixHint: '增加一条非法输入自检可确保状态边界不会被意外写坏。',
      });
    } else if ('steps' in manifest.selfTest && !manifest.selfTest.steps.some(item => item.kind === 'invalid-input-rejected')) {
      addDiagnostic(warnings, {
        severity: 'warning',
        code: 'MISSING_NEGATIVE_SELF_TEST',
        category: 'self-test',
        location: { field: 'manifest.selfTest.steps' },
        message: '自检流程中尚缺少非法输入拒绝（invalid-input-rejected）步骤。',
        fixHint: '在 selfTest.steps 中补充非法输入拒绝步骤。',
      });
    }
  }

  if (authoredSource) {
    if (!/--canvas|--ink/.test(authoredSource.css)) {
      addDiagnostic(warnings, {
        severity: 'warning',
        code: 'MISSING_THEME_TOKENS',
        category: 'security',
        location: { field: 'authoredSource.css' },
        message: '自定义 CSS 未显式引用宿主主题变量（如 --canvas、--ink、--primary）。',
        fixHint: '建议复用宿主主题变量以自动适配浅色与深色模式。',
      });
    }
  }
}

export function validateComponentPackage(
  rawInput: unknown,
  options: ValidateComponentOptions = {},
): ComponentValidationReport {
  const errors: ComponentValidationDiagnostic[] = [];
  const warnings: ComponentValidationDiagnostic[] = [];

  const parsed = componentImportSchema.safeParse(rawInput);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      addDiagnostic(errors, {
        severity: 'error',
        code: `SCHEMA_${issue.code.toUpperCase()}`,
        category: 'schema',
        location: { field: issue.path.length ? issue.path.join('.') : 'bundle' },
        message: issue.message,
        fixHint: '请对照 formatVersion 与资源清单规范修正对应字段。',
      });
    }
    return componentValidationReportSchema.parse({
      valid: false,
      capabilityLevel: inferCapabilityLevel(rawInput),
      errors,
      warnings,
    });
  }

  const bundle = parsed.data;
  const { manifest } = bundle;
  const capabilityLevel = manifestCapabilityLevel(manifest);

  const entryBytes = checkBase64Resource(
    bundle.contentBase64,
    manifest.entry,
    { requireUtf8: true, field: 'contentBase64', file: 'entry.html' },
    errors,
  );

  const algo = manifestAlgorithm(manifest);
  if (algo && bundle.algorithmBase64 !== undefined) {
    checkBase64Resource(
      bundle.algorithmBase64,
      algo.resource,
      { requireWasm: true, field: 'algorithmBase64', file: 'algorithm.wasm' },
      errors,
    );
  }

  const depsSubmitted = new Map((bundle.dependencies ?? []).map(item => [item.resourceId, item.contentBase64]));
  for (const dep of manifestDependencies(manifest)) {
    const encoded = depsSubmitted.get(dep.resourceId);
    if (encoded === undefined) {
      addDiagnostic(errors, {
        severity: 'error',
        code: 'DEPENDENCY_MISSING_PAYLOAD',
        category: 'resource',
        location: { field: 'dependencies', file: dep.dependencyId },
        message: `缺少依赖 ${dep.dependencyId} (${dep.package}@${dep.version}) 的脚本内容。`,
        fixHint: '请确保每个声明的 dependencyId 都在 dependencies 数组中上传对应脚本字节。',
      });
      continue;
    }
    checkBase64Resource(
      encoded,
      dep,
      { requireUtf8: true, field: `dependencies.${dep.dependencyId}`, file: `${dep.dependencyId}.js` },
      errors,
    );
  }

  const runtime = runtimeAdapter(manifest);
  const runtimeSubmitted = new Map((bundle.runtimeResources ?? []).map(item => [item.resourceId, item.contentBase64]));
  if (runtime) {
    for (const item of runtime.resources) {
      const encoded = runtimeSubmitted.get(item.resourceId);
      if (encoded === undefined) {
        addDiagnostic(errors, {
          severity: 'error',
          code: 'RUNTIME_RESOURCE_MISSING_PAYLOAD',
          category: 'resource',
          location: { field: 'runtimeResources', file: item.path },
          message: `缺少运行时资源 ${item.path}。`,
          fixHint: '请确认 runtimeResources 包含清单声明的全部文件。',
        });
        continue;
      }
      checkBase64Resource(
        encoded,
        item,
        {
          requireUtf8: item.mediaType === 'text/javascript' || item.mediaType === 'application/json' || item.mediaType === 'text/plain',
          requireWasm: item.role === 'toolchain-wasm',
          field: `runtimeResources.${item.path}`,
          file: item.path,
        },
        errors,
      );
    }
  }

  if (options.authoredSource) {
    scanSecurityText(options.authoredSource.markup, { file: 'authored.html', field: 'authoredSource.markup' }, errors);
    scanSecurityText(options.authoredSource.css, { file: 'authored.css', field: 'authoredSource.css' }, errors);
    scanSecurityText(options.authoredSource.script, { file: 'authored.js', field: 'authoredSource.script' }, errors);
    if (options.authoredSource.script.trim()) {
      try {
        new Script(options.authoredSource.script);
      } catch (reason) {
        addDiagnostic(errors, {
          severity: 'error',
          code: 'SCRIPT_SYNTAX_ERROR',
          category: 'schema',
          location: { file: 'authored.js', field: 'authoredSource.script' },
          message: `页面脚本存在语法错误：${reason instanceof Error ? reason.message : '无法解析'}`,
          fixHint: '请检查 authoredSource.script 中的括号、引号及 ES 语法。',
        });
      }
    }
  } else if (entryBytes) {
    scanSecurityText(entryBytes.toString('utf8'), { file: 'entry.html', field: 'contentBase64' }, errors);
  }

  checkManifestSpecifics(bundle, options.authoredSource, options.knownRegisteredAdapters, errors, warnings);

  return componentValidationReportSchema.parse({
    valid: errors.length === 0,
    capabilityLevel,
    errors,
    warnings,
  });
}
