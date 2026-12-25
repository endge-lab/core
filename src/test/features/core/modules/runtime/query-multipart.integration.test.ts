import type { AxiosInstance } from 'axios'

import { Raph } from '@raphy-js/raph'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Endge } from '@/features/core/kernel/endge'
import { RQuery } from '@/features/core/modules/domain/entities/RQuery'
import { compileQuerySource } from '@/features/core/modules/source/services/compilers/query-source-compile'
import { prepareTestCompilerContext, resetTestCompilerContext } from '@/test/helpers/compiler-context'

const source = `defineQuery({
  kind: 'rest',
  props: defineProps({ file: field(File), version: field(Number) }),
  request: {
    endpoint: 'https://upload.example.test',
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data' },
    auth: { mode: 'none' },
    bodyType: 'multipart',
    acceptStatuses: [201, 422],
    body: body(({ prop }) => ({ file: prop('file'), version: prop('version'), enabled: false, other: null })),
  },
  outputs: { status: output().from(responseStatus()), result: output().from(response()) },
})`

describe('rEST multipart с одноразовым файлом', () => {
  beforeEach(prepareTestCompilerContext)
  afterEach(async () => {
    vi.restoreAllMocks()
    await Endge.runtime.reset()
    resetTestCompilerContext()
    Endge.program.clear()
    Endge.domain.reset()
    Raph.reset()
  })

  it.each([201, 422])('отдаёт статус %i и тело через outputs, скрывает файл от observer', async (status) => {
    const query = Object.assign(new RQuery(), { id: 880, identity: 'send-file', name: 'Upload', source })
    Endge.domain.addQuery(query)
    expect(compileQuerySource(source).diagnostics).toEqual([])
    expect(Endge.compiler.buildQuery(query).status).toBe('valid')
    const http = (Endge.runtime.query as unknown as { _executor: { _http: AxiosInstance } })._executor._http
    const request = vi.spyOn(http, 'request').mockResolvedValue({ status, data: { ok: status === 201 } })
    const onRequest = vi.fn()
    const file = new File(['secret'], 'example.txt')
    const result = await Endge.runtime.query.run(query, { file, version: 0 }, null, { observer: { onRequest } })
    const [config] = request.mock.calls[0]!
    const body = config.data as FormData
    expect(body).toBeInstanceOf(FormData)
    expect(await (body.get('file') as File).text()).toBe('secret')
    expect((body.get('file') as File).name).toBe(file.name)
    expect(body.get('version')).toBe('0')
    expect(body.get('enabled')).toBe('false')
    expect(body.has('other')).toBe(false)
    expect(config.headers).not.toHaveProperty('content-type')
    expect(config.validateStatus?.(status)).toBe(true)
    expect(config.validateStatus?.(409)).toBe(false)
    expect(config.validateStatus?.(500)).toBe(false)
    expect(onRequest.mock.calls[0]?.[0].body).toBeUndefined()
    expect(result).toEqual({ status, result: { ok: status === 201 } })
    await expect(Endge.runtime.query.run(query, { version: 1 })).rejects.toThrow('File')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['method: \'POST\'', 'method: \'GET\''],
    ['bodyType: \'multipart\'', 'bodyType: \'json\''],
    ['bodyType: \'multipart\'', 'bodyType: \'multipart\', formUrlencoded: true'],
    ['\'multipart/form-data\'', 'prop(\'file\')'],
    ['method: \'POST\'', 'method: \'POST\', path: prop(\'file\')'],
    ['[201, 422]', '[0]'],
    ['[201, 422]', '[]'],
    ['responseStatus()', 'responseStatus(\'code\')'],
  ])('отклоняет некорректную настройку %s → %s', (before, after) => {
    expect(compileQuerySource(source.replace(before, after)).artifact).toBeNull()
  })
})
