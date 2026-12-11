# bash 
sleep 1s
rm -f "$1/app-bak.asar"
mv $1/app.asar $1/app-bak.asar
mv $1/update.asar $1/app.asar
exec $2 --no-sandbox
