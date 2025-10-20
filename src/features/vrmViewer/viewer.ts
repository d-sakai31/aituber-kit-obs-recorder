import * as THREE from 'three'
import { Model } from './model'
import { loadVRMAnimation } from '@/lib/VRMAnimation/loadVRMAnimation'
import { buildUrl } from '@/utils/buildUrl'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

/**
 * three.jsを使った3Dビューワー
 *
 * setup()でcanvasを渡してから使う
 */
export class Viewer {
  public isReady: boolean
  public model?: Model

  private _renderer?: THREE.WebGLRenderer
  private _clock: THREE.Clock
  private _scene: THREE.Scene
  private _camera?: THREE.PerspectiveCamera
  private _cameraControls?: OrbitControls

  constructor() {
    this.isReady = false

    // scene
    const scene = new THREE.Scene()
    this._scene = scene

    // light
    const directionalLight = new THREE.DirectionalLight(0xffffff, 1.8)
    directionalLight.position.set(1.0, 1.0, 1.0).normalize()
    scene.add(directionalLight)

    const ambientLight = new THREE.AmbientLight(0xffffff, 1.2)
    scene.add(ambientLight)

    // animate
    this._clock = new THREE.Clock()
    this._clock.start()
  }

  public loadVrm(url: string) {
    if (this.model?.vrm) {
      this.unloadVRM()
    }

    // gltf and vrm
    this.model = new Model(this._camera || new THREE.Object3D())
    this.model.loadVRM(url).then(async () => {
      if (!this.model?.vrm) return

      // Disable frustum culling
      this.model.vrm.scene.traverse((obj) => {
        obj.frustumCulled = false
      })

      this._scene.add(this.model.vrm.scene)

      const vrma = await loadVRMAnimation(buildUrl('/idle_loop.vrma'))
      if (vrma) this.model.loadAnimation(vrma)

      // HACK: アニメーションの原点がずれているので再生後にカメラ位置を調整する
      requestAnimationFrame(() => {
        this.resetCamera()
      })
    })
  }

  public unloadVRM(): void {
    if (this.model?.vrm) {
      this._scene.remove(this.model.vrm.scene)
      this.model?.unLoadVrm()
    }
  }

  /**
   * Reactで管理しているCanvasを後から設定する
   */
  public setup(canvas: HTMLCanvasElement) {
    const parentElement = canvas.parentElement
    const width = parentElement?.clientWidth || canvas.width
    const height = parentElement?.clientHeight || canvas.height

    // renderer
    this._renderer = new THREE.WebGLRenderer({
      canvas: canvas,
      alpha: true,
      antialias: true,
    })
    this._renderer.setSize(width, height)
    this._renderer.setPixelRatio(window.devicePixelRatio)

    // camera
    this._camera = new THREE.PerspectiveCamera(20.0, width / height, 0.1, 20.0)
    this._camera.position.set(0, 1.3, 1.5)

    // camera controls
    this._cameraControls = new OrbitControls(
      this._camera,
      this._renderer.domElement
    )
    this._cameraControls.screenSpacePanning = true
    // 初期ターゲット（中央）
    this._cameraControls.target.set(0, 1.3, 0)
    this._cameraControls.update()

    window.addEventListener('resize', () => {
      this.resize()
    })
    this.isReady = true
    this.update()
  }

  /**
   * canvasの親要素を参照してサイズを変更する
   */
  public resize() {
    if (!this._renderer) return

    const parentElement = this._renderer.domElement.parentElement
    if (!parentElement) return

    this._renderer.setPixelRatio(window.devicePixelRatio)
    this._renderer.setSize(
      parentElement.clientWidth,
      parentElement.clientHeight
    )

    if (!this._camera) return
    this._camera.aspect = parentElement.clientWidth / parentElement.clientHeight
    this._camera.updateProjectionMatrix()
  }

  /**
   * VRMのheadノードを参照してカメラ注視点と距離・角度を調整する
   *  - 顔を画面の「右寄り」（四分割1/4〜やや外側）に配置
   *  - 顔の見かけサイズを小さく（距離を係数で拡大）
   *  - 角度（Y回り＝方位角、X回り＝俯瞰/煽り）でアングルを変更
   *  - カメラを動かして“キャラを画面内で10%左へ”寄せる（水平オフセット）
   */
  public resetCamera() {
    const headNode = this.model?.vrm?.humanoid.getNormalizedBoneNode('head')
    if (!headNode || !this._camera) return

    const headWPos = headNode.getWorldPosition(new THREE.Vector3())

    // ===== 距離・角度パラメータ（ユーザー調整値を尊重） =====
    const distanceScale = 1.2           // 距離倍率
    const angleY = Math.PI / -1.08      // 方位角（Y回り）
    const angleX = -Math.PI / -1.03     // 仰角（X回り）

    // 現在距離→スケール
    const baseDistance = this._camera.position.distanceTo(headWPos)
    const distance = baseDistance * distanceScale

    // 角度を反映したカメラ位置（head基準の球面座標）
    const offset = new THREE.Vector3(
      Math.sin(angleY) * Math.cos(angleX) * distance, // X
      Math.sin(angleX) * distance,                    // Y
      Math.cos(angleY) * Math.cos(angleX) * distance  // Z
    )
    this._camera.position.copy(headWPos.clone().add(offset))

    // ===== オフセンター量の算出（FOV×距離からワールド量へ換算） =====
    const vFovRad = THREE.MathUtils.degToRad(this._camera.fov)
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * this._camera.aspect)

    // 右寄り（X方向）：-0.7 で四分割1/4より少し外側
    const screenOffsetX = -0.7
    const targetXWorld = Math.tan(hFovRad / 2) * distance * screenOffsetX

    // 注視点（target）はXのみ右へ（Y/Zは頭に合わせる）※後で update() する
    const target = new THREE.Vector3(
      headWPos.x + targetXWorld,
      headWPos.y,
      headWPos.z
    )

    // ===== “画面内で10%左へ”はカメラを右へスライドして実現 =====
    // 半画面幅（ワールド）＝ tan(hFov/2) * distance
    // 10% 左寄せ → カメラを「右ベクトル」に +0.10 * 半画面幅 だけ動かす
    const halfWidthWorld = Math.tan(hFovRad / 2) * distance
    const shiftLeftNDC = 0.10
    const lateralWorld = halfWidthWorld * shiftLeftNDC

    // カメラの右ベクトル（viewDir × up）
    const viewDir = target.clone().sub(this._camera.position).normalize()
    const right = new THREE.Vector3().crossVectors(viewDir, this._camera.up).normalize()

    // カメラを右へ移動（＝被写体は画面内で左に見える）
    this._camera.position.addScaledVector(right, lateralWorld)

    // 最後に target を反映して更新
    this._cameraControls?.target.copy(target)
    this._cameraControls?.update()
  }

  public update = () => {
    requestAnimationFrame(this.update)
    const delta = this._clock.getDelta()
    // update vrm components
    if (this.model) {
      this.model.update(delta)
    }

    if (this._renderer && this._camera) {
      this._renderer.render(this._scene, this._camera)
    }
  }
}
