import type { Generation } from "./types";
import styles from "./workbench.module.css";

export function BuildDetails({ generation }: { generation?: Generation }) {
  if (!generation?.sandbox.length)
    return <span className={styles.muted}>历史构建</span>;
  return (
    <details className={styles.buildDetails}>
      <summary>构建详情</summary>
      <div className={styles.buildLog}>
        <div>
          生成请求 <code>{generation.id}</code>
        </div>
        {generation.sandbox.map((build) => {
          const r = build.report;
          return (
            <section key={build.id}>
              <strong>
                {build.error
                  ? "构建失败"
                  : build.finishedAt
                    ? "沙箱构建成功"
                    : generation.status === "pending" &&
                        generation.sandbox.at(-1) === build
                      ? "构建中"
                      : "构建中断"}
              </strong>
              <div>
                构建编号 <code>{build.id}</code>
              </div>
              <div>
                源码 SHA-256 <code>{build.digest}</code>
              </div>
              {r && (
                <>
                  <div>Rootless Podman · 禁用网络</div>
                  <div>
                    容器 <code>{r.name}</code>
                  </div>
                  <div>
                    镜像 SHA-256 <code>{r.image}</code>
                  </div>
                </>
              )}
              <details>
                <summary>构建输入 · {build.inputs.length} 个文件</summary>
                {build.inputs.map((file) => (
                  <code key={file}>/workspace/{file}</code>
                ))}
              </details>
              {build.outputs?.map((file) => (
                <div key={file.path}>
                  /workspace/dist/{file.path} · {file.bytes} B
                  <code>SHA-256 {file.sha256}</code>
                </div>
              ))}
              <strong>构建日志</strong>
              <div>{new Date(build.startedAt).toLocaleString()} · 提交构建</div>
              {r && (
                <>
                  <div>
                    容器运行及启动 {r.elapsed} ms · 退出码{" "}
                    {r.exitCode ?? "未知"}
                  </div>
                  {r.compileMs !== undefined && (
                    <div>
                      编译 {r.compileMs} ms · 内存峰值{" "}
                      {((r.peak ?? 0) / 1048576).toFixed(1)} MiB
                    </div>
                  )}
                  <div>
                    {r.cleaned ? "工作区已清理" : "工作区清理未确认"} ·{" "}
                    {r.cleanupMs} ms
                  </div>
                </>
              )}
              {build.finishedAt && (
                <div>
                  {new Date(build.finishedAt).toLocaleString()} ·{" "}
                  {build.error ?? "产物校验通过"}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </details>
  );
}
