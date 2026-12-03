# <img src="icons/icon-192.png" alt="" width="32"> Aurix

Asistente visual web que detecta objetos con la cámara y anuncia por voz de qué lado están y a qué distancia aproximada. La detección se ejecuta en el dispositivo con modelos YOLO en formato ONNX.

![Vista del asistente visual de Aurix con la cámara apagada y el panel de controles](docs/aurix.png)

- 🎥 Usa la cámara para detectar objetos con los modelos incluidos.
- 🔊 Elige entre los modos de alerta, descriptivo y bajo demanda.
- 🏠 Etiqueta fotos para entrenar un modelo propio o carga uno ya entrenado.

## ▶️ Ejecutar en local

Desde la raíz del proyecto, ejecuta `python -m http.server 8000`. Abre `http://localhost:8000` en el navegador y concede acceso a la cámara cuando se solicite.
