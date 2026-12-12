# Star Launcher

Electron + TypeScript 기반 마인크래프트 자바 에디션 런처 (MVP).

## 실행
```bash
npm install      # Electron 바이너리도 함께 받아집니다
npm start        # 빌드 후 실행
npm test         # 코어 로직 단위 테스트
npm run typecheck
```
Java 17(1.20.1) / Java 21(1.21.x)이 시스템에 설치되어 있어야 합니다 (자동 설치는 아직 없음).

Java 8을 쓰는 버전(1.16.5 이하)은 Java 8이 있어야 합니다.

## 0.2.0 변경
- 게임 중지 버튼 추가
- 수정: Java 8 버전이 상위 Java로 실행되던 문제, 1.7.2 이하 에셋 누락, 실행 실패 시 "실행 중"에 멈추는 문제
- 수정: 인스턴스 전환 시 상태·모드 목록이 섞이는 문제, 검색 결과 중복, 버전 로딩 전 인스턴스 생성, 동시 다운로드 충돌

## 0.3.0 변경
- 모드 탭에서 Modrinth / CurseForge 선택. CurseForge는 [개발자 콘솔](https://console.curseforge.com)에서 발급한 API 키가 필요합니다 (OS 암호화 저장).
- 제작자가 외부 배포를 막은 CurseForge 모드는 설치할 수 없습니다.
- "모두 업데이트" 버튼, 두 사이트 간 같은 모드 중복 설치 방지.

## 0.4.0 변경
- Forge / NeoForge 지원. 첫 실행 때 공식 설치기를 내려받아 화면 없이 실행합니다 (데이터는 런처 폴더에만 설치).
- NeoForge는 Minecraft 1.20.2 이상만 지원합니다. 설치기가 `--installClient`를 지원하지 않는 오래된 Forge는 설치되지 않습니다.
- 모드 검색·설치·업데이트가 인스턴스의 로더에 맞춰집니다.

## 0.4.1 변경
- Forge/NeoForge는 기본으로 권장(정식) 버전만 설치합니다. 없으면 안내하며, 원할 때만 베타/최신 빌드를 고를 수 있습니다.
- 기존 인스턴스는 "권장 버전으로 변경" 버튼으로 바꿀 수 있습니다.

## 구조
- `src/core/`  Electron 비의존 코어: 매니페스트·다운로드·라이브러리 규칙·Java 탐색·인자 조립·인스턴스
- `src/main/`  Electron 메인 프로세스(IPC, 게임 프로세스 관리) + preload
- `src/renderer/`  UI (밤하늘 테마)
- `test/`  node:test 기반 테스트

데이터 위치: Electron `userData/minecraft/{libraries,assets,versions,instances}`.
인스턴스마다 `game/`(월드·모드·옵션)과 `natives/`가 분리됩니다. 라이브러리와 에셋은 공유합니다.

## 모드
- 인스턴스 생성 시 **Fabric 설치**를 켜면 Fabric Loader가 함께 설정됩니다 (기존 인스턴스는 모드 탭에서 설치 가능).
- 모드 탭: Modrinth 검색(해당 인스턴스의 MC 버전 + Fabric 호환만) → 설치 → 설치된 모드 목록/삭제.
- 필수 의존성(예: Fabric API)은 자동 설치되고 "의존성" 태그로 표시됩니다. 설치 기록은 `instances/<id>/mods.json`.
- `src/core/modrinth.ts`의 `USER_AGENT`를 배포 전에 실제 프로젝트 주소/연락처로 바꾸세요 (Modrinth 요구사항).

## 로드맵
1. Mojang 공식 Java 런타임 자동 설치
2. 모드 업데이트 확인, 의존성 정리(고아 의존성 삭제), Forge/NeoForge/Quilt
3. Microsoft 로그인 (Mojang의 Azure 앱 승인 필요)
4. 인스턴스별 Java 경로/JVM 인자 설정, 스킨/계정 UI
