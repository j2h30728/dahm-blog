---
publish: true
title: Orval이 같은 enum을 두 번 만들길래
slug: orval-zod-enum-reuse
date: 2026-12-06
tags: []
summary: 사내 API 생성기가 만든 Zod 파일에서 같은 enum이 두 번 선언됐다. Response 쪽에서는 이미 선언된 를 쓰고 있었는데, request 쿼리 쪽에서는 같은 enum을 인라인으로 한 번 더 선언했다.OpenAPI를 다시 보니 응답과 쿼리 둘 다 를 가리킨다. 도 켜 둔 상태였다. Orval 옵션 문서의 참조 대
---

사내 API 생성기가 만든 Zod 파일에서 같은 enum이 두 번 선언됐다. Response 쪽에서는 이미 선언된 `Language`를 쓰고 있었는데, request 쿼리 쪽에서는 같은 enum을 인라인으로 한 번 더 선언했다.

```ts
export const Language = zod.enum(['ENGLISH', 'JAPANESE'])

export const GetCoursesQueryParams = zod.object({
  language: zod.enum(['ENGLISH', 'JAPANESE']).optional(),
})
```

OpenAPI를 다시 보니 응답과 쿼리 둘 다 `#/components/schemas/Language`를 가리킨다. `generateReusableSchemas`도 켜 둔 상태였다.

> **`generateReusableSchemas`** [Orval 옵션 문서](https://orval.dev/docs/reference/configuration/output/#generatereusableschemas)
>
> - `components.schemas`의 참조 대상을 `Language`처럼 이름을 붙인 Zod 스키마로 내보내는 옵션
> - 생성 코드에서 그 스키마를 참조할 때는 같은 이름을 사용

같은 `$ref`를 읽는데 쿼리 코드만 이런 결과가 된 이유가 궁금했다. [Orval 이슈 #4584](https://github.com/orval-labs/orval/issues/4584)

## 원인을 찾기 위해 Orval만 돌려 보기

사내 래퍼를 제외하고 같은 스펙을 Orval에 직접 넣었다. 고정 버전 `8.31.0`에서도, 이슈에 기록한 `8.48.0`에서도 쿼리에 같은 enum이 한 번 더 나왔다.

`GET /courses`에 optional `language` 파라미터 하나를 두고 `components.schemas`의 `Language`를 참조하면 재현됐다.

```yaml
- name: language
  in: query
  required: false
  schema:
    $ref: '#/components/schemas/Language'
```

여기서 `schema`를 `allOf`로 바꿔서 돌려봤다.

```yaml
schema:
  allOf:
    - $ref: '#/components/schemas/Language'
```

이거 웬걸, 같은 설정으로 돌렸는데 이번에는 `Language.optional()`이 나왔다. 허용값은 그대로고 바뀐 건 참조가 놓인 자리뿐이었다. Orval이 `allOf`를 어디서 읽는지 찾아봤다. [전체 재현 스펙과 Orval 설정](https://github.com/orval-labs/orval/issues/4584#issue-6542889526)

## `resolveRef()`를 지나고 나면

`parseParameters()` 초반에서 `resolveRef()`를 부른다. 직접 `$ref`를 넘기면 여기서 `{ type: 'string', enum: [...] }`으로 펼쳐진다. `allOf`로 한 번 감싸면 안쪽 참조가 Zod 생성기까지 남는다. 생성기는 그 참조에서 이름을 읽어 쿼리 코드에 `Language`를 쓴다. [Orval 8.31.0의 참조 해석](https://github.com/orval-labs/orval/blob/v8.31.0/packages/core/src/resolvers/ref.ts#L77-L123) · [Zod 생성기에 넘기는 스키마](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L3346-L3405)

![Orval 8.31.0에서 직접 schema.$ref는 enum 정의로 펼쳐지고, allOf 안에 남은 $ref는 namedRef를 거쳐 Language.optional()로 생성되는 비교](/blog-assets/fa19cf95af4dbeab8e1ecb5d75c43c5240f0353ae43242894aad6432828c45c2.svg)

`allOf`는 참조 위치에 따라 출력이 달라지는지 확인할 때만 썼다. 업무 코드에서는 기존의 직접 `$ref`를 유지한 채 Orval의 수정을 기다렸다.

## 이슈를 올리고 받은 답

깃 이슈에 기대한 출력과 실제 출력을 정리해서 올렸다. 사내에서 고정한 Orval은 `8.31.0`이었고, 이슈에 올린 예제는 Orval `8.48.0`과 Zod `4.6.6`으로 재현했다. 버그라면 더 살펴보고 PR도 보내 보고 싶다고 덧붙였다. (ㅎㅎ) [이슈 #4584](https://github.com/orval-labs/orval/issues/4584)

이슈를 올리고 몇 분 뒤 컨트리뷰터의 답변이 올라왔다. `master`에서도 재현됐고 `allOf`와 비교한 예제 덕에 원인을 빨리 찾았다고 했다. 내가 올린 건 쿼리의 enum이었는데, path, query, header에서 컴포넌트를 직접 참조할 때도 같은 문제가 있었다. 테스트에는 직접 `schema.$ref`를 쓰는 경우와 `components.parameters`를 거쳐 스키마를 참조하는 경우를 넣으면 좋겠다고 했다. [첫 답변과 회귀 테스트 제안](https://github.com/orval-labs/orval/issues/4584#issuecomment-7079803929)

기여를 권하던 코멘트가 올라오고 몇 분 뒤, 버그를 수정할 수 있는 좋은 방법을 찾았다고 컨트리뷰터가 직접 PR을 열었다. (크 빠르다 빨라) 수정본에서 공개 예제가 `Language.optional()`로 나온다며 처음 문제가 났던 스펙으로도 한 번 확인해 달라고 했다. PR을 읽고 초기 빌드 `8835e24`를 우리 스펙에 돌려 보니, 원하던 `Language.optional()`이 나왔다. 검증 결과를 PR에 답글로 남겼다. [PR을 올리겠다는 답변](https://github.com/orval-labs/orval/issues/4584#issuecomment-7079830710) · [실제 스펙 검증 요청](https://github.com/orval-labs/orval/issues/4584#issuecomment-7079874489) · [PR 검증 댓글](https://github.com/orval-labs/orval/pull/4586#issuecomment-7080096466)

PR 리뷰에서 한 가지가 더 나왔다. `Filter/properties/level`처럼 컴포넌트 안의 필드를 가리키는 참조를 초기 패치에 넘기니 `zod.unknown()`이 나왔다. 원래 있던 enum 제약이 빠진 것이다. 최종 패치는 `Language`처럼 컴포넌트 전체를 가리키는 참조만 이름으로 연결하고, 안쪽 필드는 기존처럼 스키마를 펼쳐 처리했다. [PR 리뷰와 수정 답글](https://github.com/orval-labs/orval/pull/4586#discussion_r4658334258)

수정이 들어간 Orval `8.50.0`이 나온 뒤 업무 코드의 버전을 올렸다. 원본 스펙의 직접 `$ref`로도 `Language.optional()`이 나왔다. [Orval 8.50.0 릴리스](https://github.com/orval-labs/orval/releases/tag/v8.50.0)

## 부록 · Orval 8.31.0 코드에서 본 것

### 쿼리 파라미터를 어디서 꺼내는지 봤다

사내 코드에서 Orval을 부르는 곳부터 따라갔다. 우리가 쓰는 `generateWithOrval()`은 Orval의 `generate()`에 붙인 이름이다. `input.target`에 OpenAPI 객체를 넣고 `client: 'zod'`, `mode: 'single'`로 호출하면, `normalizeOptions()`를 거쳐 `generateSpec()`이 실행된다. [Orval 8.31.0 공개 진입점](https://github.com/orval-labs/orval/blob/v8.31.0/packages/orval/src/index.ts#L1) · [객체 설정의 실행 경로](https://github.com/orval-labs/orval/blob/v8.31.0/packages/orval/src/generate.ts#L85-L98)

![랭디 어댑터의 OpenAPI 객체가 importSpecs에서 API별 Zod 코드로 변환되고, writeSpecs에서 파일로 저장되는 순서](/blog-assets/16d7cf739741ba1de503de9dd916ef68889094dc18704a3a3be60ebf7c8e43cf.svg)

코드를 따라가 보니 `parseParameters()`는 이미 `importSpecs()` 안에서 실행되고 있었다. `importOpenApi()`가 필터를 적용한 스펙을 `context.spec`에 담는다. 그걸 받은 `getApiBuilder()`가 `generateOperations()`로 API별 Zod 코드를 만들고, 그 과정에서 `generateZodRoute()`가 파라미터를 읽는다. [문맥을 만드는 코드](https://github.com/orval-labs/orval/blob/v8.31.0/packages/orval/src/import-open-api.ts#L65-L105) · [API별 생성기 호출](https://github.com/orval-labs/orval/blob/v8.31.0/packages/orval/src/client.ts#L264-L284) · [`generateZodRoute()` 호출](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L3895-L3920)

내가 재현한 `GET /courses`로 보면 아래처럼 파라미터를 꺼낸다. 중간에 어떤 값이 들어가는지와 최종 생성 코드는 Orval `8.31.0`에서 직접 확인했다.

```ts
// generateZodRoute()의 관련 부분을 축약
const pathItem = context.spec.paths['/courses']
const data = [
  ...(pathItem.parameters ?? []),
  ...(pathItem.get?.parameters ?? []),
]

const parsedParameters = parseParameters({
  data,
  context,
  // API 이름, Zod 버전, 검증·생성 옵션도 전달한다.
  useReusableSchemas: context.output.override.zod.generateReusableSchemas,
})
```

여기서 `data`에는 경로 공통 파라미터부터 넣고, 그 뒤에 GET 전용 파라미터를 붙인다. 이 목록에 `$ref`가 있으면 같이 넘긴 `context.spec`에서 대상을 찾아간다. [경로와 메서드에서 파라미터를 꺼내는 코드](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L3499-L3520)

### 직접 `$ref`를 넘겼을 때

`parseParameters()`에 들어가니 파라미터마다 제일 먼저 `resolveRef()`를 부른다.

```ts
const { schema: parameter } = resolveRef(val, context)
```

`schema`가 두 번 나와서 뭘 가리키는지부터 구분했다. 반환값에서 꺼낸 `schema`는 파라미터 전체다. 그 안의 `parameter.schema`가 `language` 값의 검증 규칙이고, 아래 코드는 그 안쪽을 본다. [`parseParameters()`의 호출부](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L3346-L3372)

```ts
// resolveRef()에서 안쪽 schema를 처리하는 분기를 축약
const nested = 'schema' in node ? node.schema : undefined

if (isObject(nested) && isReference(nested) && typeof nested.$ref === 'string') {
  const resolved = resolveRef(nested, context, imports)

  return {
    schema: { ...node, schema: resolved.schema },
    imports: resolved.imports,
  }
}
```

`node.schema`에 직접 `$ref`를 넣어 보니 `resolveRef()`가 한 번 더 호출됐다. 그 안에서 `getSchema()`가 `context.spec`의 `Language` 정의를 찾고, 바깥 호출이 그 값을 파라미터의 `schema`에 넣어 돌려준다. [`resolveRef()`의 중첩 참조와 대상 조회](https://github.com/orval-labs/orval/blob/v8.31.0/packages/core/src/resolvers/ref.ts#L77-L141)

직접 `$ref`를 넣었을 때 실제로 돌아온 값은 이랬다.

```ts
{
  schema: {
    name: 'language',
    in: 'query',
    required: false,
    schema: {
      type: 'string',
      enum: ['ENGLISH', 'JAPANESE'],
    },
  },
  imports: [{ name: 'Language', schemaName: 'Language' }],
}
```

`imports`에는 아직 `Language`라는 이름이 있었다. 그런데 `parseParameters()`의 첫 줄을 다시 보면 파라미터만 꺼낸다. 재사용 옵션이 켜진 상태로 Zod 생성기에 들어가는 값도 이미 `{ type, enum }`으로 펼쳐진 `parameter.schema`였다. [`schemaForGen`을 선택하는 코드](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L3357-L3405)

그 값을 받은 `generateZodValidationSchemaDefinition()`은 `enum`을 만들고 `optional`을 붙이라고 기록한다. `parseParameters()`는 `getParameterFunctions()`에서 쿼리 필드들을 모아 `queryParams`를 만들고, `parseZodValidationSchemaDefinition()`이 그걸 코드로 바꾼다. 파일에서 처음 봤던 `zod.enum(...).optional()`이 이렇게 나온다. [enum과 optional 정의 생성](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L1753-L1817) · [쿼리 객체 정의](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L3414-L3459) · [렌더링 호출](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L3608-L3618)

```ts
// language 필드의 중간 정의
{
  functions: [
    ['enum', "['ENGLISH', 'JAPANESE']"],
    ['optional', undefined],
  ],
  consts: [],
}

// 최종 생성 파일의 language 필드
"language": zod.enum(['ENGLISH', 'JAPANESE']).optional()
```

### `allOf`로 감싸서 넘겼을 때

같은 참조를 `allOf`로 감싸서 다시 봤다. 이번에는 `parameter.schema` 바로 아래에 `allOf`만 있다. `resolveRef()`는 그 배열 안까지 들어가지 않으니, 안쪽의 `$ref`가 Zod 생성기까지 남았다. [`resolveRef()`의 검사 범위](https://github.com/orval-labs/orval/blob/v8.31.0/packages/core/src/resolvers/ref.ts#L77-L123)

배열 안쪽을 읽는 코드는 `generateZodValidationSchemaDefinition()`에 있었다. `allOf`의 항목마다 자기 자신을 다시 부른다. 이 예제에선 재사용 옵션을 켜 뒀고 안쪽 항목이 컴포넌트를 직접 참조하니, `getRefInfo()`로 `Language`를 찾아 `namedRef`로 적어 둔다. 안쪽 항목은 `required: true`로 처리한다. 바깥 파라미터가 `required: false`라서 `.optional()`은 전체에 한 번 붙는다. [조합 항목의 재귀 호출](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L990-L1012) · [`namedRef`를 만드는 조건](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L629-L658)

```ts
// language 필드의 중간 정의
{
  functions: [
    ['allOf', [{
      functions: [
        ['namedRef', {
          name: 'Language',
          sourceRef: '#/components/schemas/Language',
        }],
      ],
      consts: [],
    }]],
    ['optional', undefined],
  ],
  consts: [],
}
```

코드로 바꾸는 단계에서는 `namedRef`의 이름을 `usedRefs`에 넣고, 그 자리에 먼저 `__REF_Language__`를 적는다. 여기서는 `allOf` 항목이 하나라 그 표현식만 남았다. `generateZodRoute()`에서 이 표식을 `Language`로 바꾸면, 테스트에서 봤던 `Language.optional()`이 나온다. [임시 표식 생성](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L2461-L2465) · [`allOf` 렌더링](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L2487-L2517) · [식별자 치환](https://github.com/orval-labs/orval/blob/v8.31.0/packages/zod/src/index.ts#L3691-L3708)

```ts
// 렌더링 직후
"language": __REF_Language__.optional()

// 임시 표식을 치환한 뒤
"language": Language.optional()
```

파일에 쓰는 쪽도 봤다. 앞에서 만든 `GetCoursesQueryParams`는 `builder.operations`에 들어 있다. `writeSingleMode()`는 `components.schemas`를 읽어 공통 `Language` 선언을 따로 만들고 그 아래에 API별 코드를 붙인다. 쿼리에서 참조가 사라진 경우에도 파일 위에는 `Language`가 있었던 이유가 여기 있었다. [API별 구현 저장](https://github.com/orval-labs/orval/blob/v8.31.0/packages/orval/src/client.ts#L337-L356) · [공통 스키마 생성](https://github.com/orval-labs/orval/blob/v8.31.0/packages/orval/src/write-zod-specs.ts#L814-L861) · [한 파일에 쓰는 순서](https://github.com/orval-labs/orval/blob/v8.31.0/packages/core/src/writers/single-mode.ts#L224-L249)
