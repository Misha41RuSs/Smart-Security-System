FROM python:3.12-slim
RUN pip install --no-cache-dir paho-mqtt==2.1.0
COPY bridge.py /bridge.py
ENTRYPOINT ["python","-u","/bridge.py"]
