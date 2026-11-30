# 05-test/results/：机器产出的结果行

一个文件一行（或多个结果组成的数组），字段固定 15 列，由测试运行器或 `autoloop run` 产出，**不许手写凑数**：

    req_id, req_rev, acceptance, test_id, kind, invoke, evidence,
    builder, verifier, run_at, result, commit, run_id, case_author, defect_id(可选)

- `autoloop run --node T-001 --builder <id> --verifier <id>`：执行用例里的 `- 执行:` 命令行，
  把 stdout/stderr 写进 `06-evidence/<REQ>/<T-id>-<run_id>.log`，把结果写进本目录。
- `node gates/judge.mjs result --from junit|tap <报告> --map <映射>`：从真实测试报告导入。
- 角色不能自证：`builder` != `verifier`，`case_author` != `builder`（G4/G6 会拦）。
- `evidence` 指向的文件必须真实存在；`commit` 必须能在仓库里找到。
